// 加载 Reflect 元数据读取能力；@Module()、@Controller()、@Get() 等装饰器会把信息写入元数据。
// 这是 TypeScript 装饰器的必要前置条件；不加载它，后续 Reflect.getMetadata() 会返回 undefined。
import 'reflect-metadata';
import express from 'express';
import type { NextFunction } from 'express';
import { ExpressAdapter } from '../platform-express/adapters/express-adapter.js';
import { NestApplication } from './nest-application.js';
import { RouterExplorer } from './router/router-explorer.js';
import { RouterResponseController } from './router/router-response-controller.js';
import {
  Logger,
  type CanActivate,
  type ClassProvider,
  type DynamicModule,
  type ExceptionFilter,
  type InjectionToken,
  type Provider,
  type RouteConflictPolicy,
  type RouteResolutionStrategy,
  type ValueProvider,
  type MiddlewareConsumer,
  type NestMiddleware,
  type MiddlewareRouteInfo,
  type MiddlewareConfigProxy,
  type PipeTransform,
  RequestMethod,
} from '../common/index.js';
import {
  GLOBAL_MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
  CONTROLLER_WATERMARK,
  PATH_METADATA,
} from '../common/constants.js';
import { APP_FILTER, APP_GUARD, APP_PIPE } from './constants.js';
import { RouteConflictException } from './errors/exceptions/route-conflict.exception.js';
import { RouteConflictDetector } from './router/route-conflict-detector.js';
import { RouteSpecificitySorter } from './router/route-specificity-sorter.js';
import { ExecutionContextHost } from './helpers/execution-context-host.js';
import { HttpAdapterHost } from './helpers/http-adapter-host.js';
import { BaseExceptionFilter } from './exceptions/base-exception-filter.js';

type ResolvedModuleReference = Function | DynamicModule;
type ModuleReference = ResolvedModuleReference | Promise<DynamicModule>;

type ModuleContext = {
  moduleType: Function;
  moduleReference: ResolvedModuleReference;
  importedModuleReferences: ResolvedModuleReference[];
  controllerTypes: Function[];
  providerTypes: Provider[];
  exportTypes: Function[];
  providers: Map<InjectionToken, unknown>;
  moduleInstance: object | undefined;
  isGlobal: boolean;
};

type MiddlewareRoute = {
  middlewareType: Function;
  path: string;
  method?: RequestMethod;
  excludedRoutes: MiddlewareRouteInfo[];
};

function isNestMiddleware(value: unknown): value is NestMiddleware {
  return typeof value === 'object' && value !== null && 'use' in value && typeof value.use === 'function';
}

function matchesExcludedPath(pattern: string, requestPath: string, caseSensitive: boolean): boolean {
  const normalizedPattern = pattern.replace(/^\/+|\/+$/g, '');

  const regexSource = normalizedPattern
    .split(/(\*[\w]+)/g)
    .map((part) => {
      if (/^\*[\w]+$/.test(part)) {
        return '.+';
      }

      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');

  return new RegExp(`^${regexSource}$`, caseSensitive ? '' : 'i').test(requestPath);
}

export class NestFactory {
  // options.rawBody 为 true 时，保留原始请求体，供 @RawBody() 读取。
  static async create(
    moduleType: Function,
    options: {
      rawBody?: boolean;
      routeConflictPolicy?: RouteConflictPolicy;
      routeResolutionStrategy?: RouteResolutionStrategy;
    } = {},
  ): Promise<NestApplication> {
    // 对应官方在扫描应用模块前输出的启动日志。
    const factoryLogger = new Logger(NestFactory.name);
    factoryLogger.log('Starting Nest application...');

    const moduleContexts = await collectModuleContexts(moduleType);

    // APP_FILTER 与 app.useGlobalFilters() 共用的全局过滤器列表
    const globalFilters: Array<ExceptionFilter | Function> = [];
    // APP_PIPE 与 app.useGlobalPipes() 共用的全局管道列表
    const globalPipes: Array<PipeTransform | Function> = [];
    // app.useGlobalGuards() 注册的全局 Guard 列表
    const globalGuards: Array<CanActivate | Function> = [];

    // 先登记所有 useValue；useClass 需要等依赖解析后再实例化。
    for (const context of moduleContexts) {
      for (const providerDefinition of context.providerTypes) {
        if (isValueProvider(providerDefinition)) {
          context.providers.set(providerDefinition.provide, providerDefinition.useValue);
        }
      }
    }

    // 先创建被导入模块的 Provider，再处理导入它的模块。
    for (const context of [...moduleContexts].reverse()) {
      const unresolvedProviderDefinitions = context.providerTypes.filter(
        (providerDefinition): providerDefinition is Function | ClassProvider =>
          typeof providerDefinition === 'function' || isClassProvider(providerDefinition),
      );

      while (unresolvedProviderDefinitions.length > 0) {
        let resolvedInThisPass = false;

        for (let index = 0; index < unresolvedProviderDefinitions.length;) {
          const providerDefinition = unresolvedProviderDefinitions[index];
          const providerType = getProviderType(providerDefinition);
          const dependencies = readProviderConstructorDependencies(providerType);
          const argumentsForProvider = dependencies.map((dependency) => {
            if (typeof dependency !== 'function') {
              return context.providers.get(dependency);
            }

            return resolveProvider(context, dependency, moduleContexts);
          });
          const allDependenciesResolved = argumentsForProvider.every((provider) => provider !== undefined);

          if (!allDependenciesResolved) {
            index += 1;
            continue;
          }

          const providerToken =
            typeof providerDefinition === 'function' ? providerDefinition : providerDefinition.provide;
          context.providers.set(providerToken, Reflect.construct(providerType, argumentsForProvider));
          unresolvedProviderDefinitions.splice(index, 1);
          resolvedInThisPass = true;
        }

        if (resolvedInThisPass) {
          continue;
        }

        const unresolvedProviderDefinition = unresolvedProviderDefinitions[0];
        const unresolvedProviderType = getProviderType(unresolvedProviderDefinition);
        const unresolvedToken = readProviderConstructorDependencies(unresolvedProviderType).find(
          (dependency) => typeof dependency !== 'function' && !context.providers.has(dependency),
        );

        if (unresolvedToken !== undefined) {
          throw new Error(
            `${unresolvedProviderType.name} 依赖的 ${String(unresolvedToken)} 未在 ${context.moduleType.name} 的 providers 中注册`,
          );
        }
      }
    }

    for (const context of moduleContexts) {
      for (const providerDefinition of context.providerTypes) {
        if (typeof providerDefinition !== 'function') {
          continue;
        }

        const provider = context.providers.get(providerDefinition);
        if (typeof provider !== 'object' || provider === null) {
          throw new Error(`${providerDefinition.name} Provider 实例未能创建`);
        }

        applyPropertyDependencies(providerDefinition, provider, context, moduleContexts);
      }
    }

    // 收集模块内以 APP_FILTER 注册的全局过滤器实例
    for (const context of moduleContexts) {
      for (const providerDefinition of context.providerTypes) {
        if (isClassProvider(providerDefinition) && providerDefinition.provide === APP_FILTER) {
          const filter = context.providers.get(APP_FILTER);

          if (filter !== undefined) {
            globalFilters.push(filter as ExceptionFilter);
          }
        }
      }
    }

    // 收集模块内以 APP_PIPE 注册的全局管道实例
    for (const context of moduleContexts) {
      for (const providerDefinition of context.providerTypes) {
        if (isClassProvider(providerDefinition) && providerDefinition.provide === APP_PIPE) {
          const pipe = context.providers.get(APP_PIPE);

          if (pipe !== undefined) {
            globalPipes.push(pipe as PipeTransform);
          }
        }
      }
    }

    // 收集模块内以 APP_GUARD 注册的全局 Guard 实例
    for (const context of moduleContexts) {
      for (const providerDefinition of context.providerTypes) {
        if (isClassProvider(providerDefinition) && providerDefinition.provide === APP_GUARD) {
          const guard = context.providers.get(APP_GUARD);

          if (guard !== undefined) {
            globalGuards.push(guard as CanActivate);
          }
        }
      }
    }

    // Provider 实例和属性依赖都准备好后，再构造各个 Module。
    for (const context of moduleContexts) {
      const dependencies = readConstructorDependencies(context.moduleType);

      const argumentsForModule = dependencies.map((dependency) => {
        const instance = resolveProvider(context, dependency, moduleContexts);
        if (instance !== undefined) {
          return instance;
        }

        throw new Error(
          `${context.moduleType.name} 依赖的 ${dependency.name} 未在其 providers 或可见导入模块 exports 中注册`,
        );
      });

      context.moduleInstance = Reflect.construct(context.moduleType, argumentsForModule) as object;
    }

    const middlewareRoutes: MiddlewareRoute[] = [];

    const middlewareConsumer: MiddlewareConsumer = {
      apply: (...middlewareTypes) => {
        const excludedRoutes: MiddlewareRouteInfo[] = [];

        const configProxy: MiddlewareConfigProxy = {
          exclude: (...routes) => {
            excludedRoutes.push(...routes.map((route) => (typeof route === 'string' ? { path: route } : route)));

            return configProxy;
          },
          forRoutes: (...routes) => {
            for (const middlewareType of middlewareTypes) {
              for (const route of routes) {
                let routeInfos: MiddlewareRouteInfo[];

                if (typeof route === 'string') {
                  routeInfos = [{ path: route }];
                } else if (typeof route === 'function') {
                  const isController = Reflect.getMetadata(CONTROLLER_WATERMARK, route);

                  if (!isController) {
                    throw new Error(`${route.name} 缺少 @Controller() 装饰器`);
                  }

                  const controllerPath: unknown = Reflect.getMetadata(PATH_METADATA, route);

                  if (typeof controllerPath === 'string') {
                    routeInfos = [{ path: controllerPath }];
                  } else if (
                    Array.isArray(controllerPath) &&
                    controllerPath.every((path): path is string => typeof path === 'string')
                  ) {
                    routeInfos = controllerPath.map((path) => ({ path }));
                  } else {
                    throw new Error(`${route.name} 的控制器路径必须是字符串或字符串数组`);
                  }
                } else {
                  routeInfos = [route];
                }

                for (const routeInfo of routeInfos) {
                  middlewareRoutes.push({
                    middlewareType,
                    path: routeInfo.path,
                    method: routeInfo.method,
                    excludedRoutes: [...excludedRoutes],
                  });
                }
              }
            }

            return middlewareConsumer;
          },
        };

        return configProxy;
      },
    };

    for (const context of moduleContexts) {
      const moduleInstance = context.moduleInstance;
      if (!moduleInstance) {
        continue;
      }

      const configure = (moduleInstance as { configure?: unknown }).configure;
      if (typeof configure === 'function') {
        await configure.call(moduleInstance, middlewareConsumer);
      }
    }

    const httpServer = express();
    httpServer.use(
      express.json({
        // verify 在解析前拿到原始字节；开启 rawBody 时存到 request.rawBody。
        verify: options.rawBody
          ? (request, _response, buffer) => {
              (request as { rawBody?: Buffer }).rawBody = buffer;
            }
          : undefined,
      }),
    );

    const adapter = new ExpressAdapter(httpServer);
    const httpAdapterHost = new HttpAdapterHost();
    httpAdapterHost.httpAdapter = adapter;

    // APP_FILTER 实例由 DI 创建，这里补上继承基类所需的适配器
    for (const filter of globalFilters) {
      if (filter instanceof BaseExceptionFilter) {
        filter.setHttpAdapterHost(httpAdapterHost);
      }
    }

    const responseController = new RouterResponseController(adapter);
    const routerExplorer = new RouterExplorer(globalFilters, adapter, globalPipes, globalGuards);
    // 冲突告警使用统一 Logger，并标记为应用上下文日志。
    const logger = new Logger(NestApplication.name);

    // 控制器实例化仍在 create() 里，路由注册推迟到 app.init()。
    const registerRoutes = (): void => {
      for (const { middlewareType, path, method, excludedRoutes } of middlewareRoutes) {
        const middlewarePath = path.startsWith('/') ? path : `/${path}`;
        const middlewarePrototype = middlewareType.prototype as { use?: unknown } | undefined;
        let middlewareHandler: NestMiddleware['use'];

        if (typeof middlewarePrototype?.use === 'function') {
          const middlewareInstance: unknown = Reflect.construct(middlewareType, []);

          if (!isNestMiddleware(middlewareInstance)) {
            throw new Error(`${middlewareType.name} 不是有效的 Middleware`);
          }

          middlewareHandler = middlewareInstance.use.bind(middlewareInstance);
        } else {
          // 函数 Middleware 在请求到来时直接调用，不实例化。
          middlewareHandler = middlewareType as NestMiddleware['use'];
        }

        httpServer.use(middlewarePath, (req, res, next) => {
          if (method !== undefined && req.method !== RequestMethod[method]) {
            return next();
          }

          const requestPath = (req.originalUrl.split('?')[0] ?? '/').replace(/^\/+|\/+$/g, '');

          const isExcluded = excludedRoutes.some((excludedRoute) => {
            const matchesMethod =
              excludedRoute.method === undefined || req.method === RequestMethod[excludedRoute.method];

            return (
              matchesExcludedPath(excludedRoute.path, requestPath, httpServer.enabled('case sensitive routing')) &&
              matchesMethod
            );
          });

          if (isExcluded) {
            return next();
          }

          const handleMiddlewareError = (error: unknown): void => {
            // Middleware 在路由选中前执行，只适用全局过滤器
            const filter = routerExplorer.selectGlobalFilter(error);
            const host = new ExecutionContextHost([req, res, next]);

            // 带路径挂载会改写 req.url，过滤器应看到完整原始路径
            const relativeUrl = req.url;
            req.url = req.originalUrl;

            try {
              if (filter) {
                filter.catch(error, host);
                return;
              }

              // 没有自定义全局过滤器时，委托内置默认异常处理
              new BaseExceptionFilter(adapter).catch(error, host);
            } finally {
              req.url = relativeUrl;
            }
          };

          const middlewareNext: NextFunction = (error?: unknown) => {
            if (error === undefined || error === null) {
              next();
              return;
            }

            handleMiddlewareError(error);
          };

          try {
            return Promise.resolve(middlewareHandler(req, res, middlewareNext)).catch(handleMiddlewareError);
          } catch (error) {
            handleMiddlewareError(error);
          }
        });
      }

      const controllers = moduleContexts.flatMap((context) =>
        context.controllerTypes.map((controllerType) => {
          // 与 Provider 一致，读取 @Inject() 覆盖后的 token
          const dependencies = readProviderConstructorDependencies(controllerType);
          const optionalDependencyIndexes = readOptionalDependencies(controllerType);

          const argumentsForController = dependencies.map((dependency, index) => {
            const instance = resolveProvider(context, dependency, moduleContexts);
            if (instance !== undefined) {
              return instance;
            }

            // 只有标记为 Optional 的缺失依赖，才允许以 undefined 注入。
            if (optionalDependencyIndexes.includes(index)) {
              return undefined;
            }

            const dependencyName = typeof dependency === 'function' ? dependency.name : String(dependency);

            throw new Error(
              `${controllerType.name} 依赖的 ${dependencyName} 未在 ${context.moduleType.name} 的 providers 或直接导入模块 exports 中注册`,
            );
          });

          const controller = Reflect.construct(controllerType, argumentsForController) as object;
          applyPropertyDependencies(controllerType, controller, context, moduleContexts);

          return controller;
        }),
      );

      const discoveredRoutes = controllers.flatMap((controller) => routerExplorer.getRoutes(controller));

      // specificity 按路径具体程度排序；默认策略保留发现顺序。
      const routes =
        options.routeResolutionStrategy === 'specificity'
          ? RouteSpecificitySorter.sort(discoveredRoutes)
          : discoveredRoutes;

      const shadowConflicts = RouteConflictDetector.detectShadowConflicts(
        routes,
        options.routeResolutionStrategy === 'specificity' ? discoveredRoutes : undefined,
      );

      // warn 只记录冲突，不阻止路由注册和应用初始化。
      if (options.routeConflictPolicy?.duplicate === 'warn') {
        const warnings = RouteConflictDetector.detectDuplicateConflicts(routes);

        for (const warning of warnings) {
          logger.warn(warning);
        }
      }

      if (options.routeConflictPolicy?.shadow === 'warn') {
        for (const warning of shadowConflicts) {
          logger.warn(warning);
        }
      }

      // error 策略先收集全部冲突，再统一拒绝初始化。
      const conflicts: string[] = [];

      if (options.routeConflictPolicy?.duplicate === 'error') {
        conflicts.push(...RouteConflictDetector.detectDuplicateConflicts(routes));
      }

      if (options.routeConflictPolicy?.shadow === 'error') {
        conflicts.push(...shadowConflicts);
      }

      if (conflicts.length > 0) {
        throw new RouteConflictException(conflicts);
      }

      routerExplorer.registerRoutes(
        routes,
        {
          get: adapter.registerGet.bind(adapter),
          post: adapter.registerPost.bind(adapter),
          put: adapter.registerPut.bind(adapter),
          delete: adapter.registerDelete.bind(adapter),
          patch: adapter.registerPatch.bind(adapter),
          options: adapter.registerOptions.bind(adapter),
          head: adapter.registerHead.bind(adapter),
          query: adapter.registerQuery.bind(adapter),
          all: adapter.registerAll.bind(adapter),
        },
        responseController,
      );
    };

    return new NestApplication(httpServer, registerRoutes, globalFilters, httpAdapterHost, globalPipes, globalGuards);
  }
}

type ClassMetadataKey = 'controllers' | 'exports';

function readClassMetadata(moduleType: Function, key: ClassMetadataKey): Function[] {
  const value: unknown = Reflect.getMetadata(key, moduleType);
  if (value === undefined) {
    return [];
  }
  if (Array.isArray(value) && value.every((item): item is Function => typeof item === 'function')) {
    return value;
  }
  throw new Error(`${moduleType.name} 的 ${key} 元数据必须是类数组`);
}

function mergeClassMetadata(
  moduleType: Function,
  key: ClassMetadataKey,
  dynamicMetadata: DynamicModule | undefined,
): Function[] {
  const staticTypes = readClassMetadata(moduleType, key);
  const dynamicTypes = dynamicMetadata?.[key] ?? [];

  if (!Array.isArray(dynamicTypes) || !dynamicTypes.every((item): item is Function => typeof item === 'function')) {
    throw new Error(`${moduleType.name} 的动态 ${key} 元数据必须是类数组`);
  }

  return [...staticTypes, ...dynamicTypes];
}

function isInjectionToken(value: unknown): value is InjectionToken {
  return typeof value === 'function' || typeof value === 'string' || typeof value === 'symbol';
}

function isValueProvider(value: unknown): value is ValueProvider {
  return (
    typeof value === 'object' &&
    value !== null &&
    'provide' in value &&
    isInjectionToken(value.provide) &&
    'useValue' in value
  );
}

function isClassProvider(value: unknown): value is ClassProvider {
  return (
    typeof value === 'object' &&
    value !== null &&
    'provide' in value &&
    isInjectionToken(value.provide) &&
    'useClass' in value &&
    typeof value.useClass === 'function'
  );
}

function getProviderType(definition: Function | ClassProvider): Function {
  return typeof definition === 'function' ? definition : definition.useClass;
}

function isProviderDefinition(value: unknown): value is Provider {
  return typeof value === 'function' || isValueProvider(value) || isClassProvider(value);
}

function readProviderMetadata(moduleType: Function, value: unknown, source: '静态' | '动态'): Provider[] {
  if (value === undefined) {
    return [];
  }
  if (Array.isArray(value) && value.every(isProviderDefinition)) {
    return value;
  }
  throw new Error(`${moduleType.name} 的${source} providers 元数据必须是类或 useValue Provider 数组`);
}

function mergeProviderMetadata(moduleType: Function, dynamicMetadata: DynamicModule | undefined): Provider[] {
  const staticProviders = readProviderMetadata(moduleType, Reflect.getMetadata('providers', moduleType), '静态');
  const dynamicProviders = readProviderMetadata(moduleType, dynamicMetadata?.providers, '动态');

  return [...staticProviders, ...dynamicProviders];
}

function isDynamicModule(value: unknown): value is DynamicModule {
  return typeof value === 'object' && value !== null && 'module' in value && typeof value.module === 'function';
}

function getModuleType(moduleReference: ResolvedModuleReference): Function {
  return typeof moduleReference === 'function' ? moduleReference : moduleReference.module;
}

function readModuleImports(moduleType: Function): ModuleReference[] {
  const value: unknown = Reflect.getMetadata('imports', moduleType);
  if (value === undefined) {
    return [];
  }

  if (
    Array.isArray(value) &&
    value.every(
      (item): item is ModuleReference => typeof item === 'function' || isDynamicModule(item) || item instanceof Promise,
    )
  ) {
    return value;
  }

  throw new Error(`${moduleType.name} 的 imports 元数据必须是 Module、DynamicModule 或 Promise 数组`);
}

async function collectModuleContexts(rootModuleType: Function): Promise<ModuleContext[]> {
  const moduleContexts: ModuleContext[] = [];
  const visitedModuleReferences = new Set<ResolvedModuleReference>();

  const visit = async (moduleReference: ModuleReference): Promise<void> => {
    const resolvedModuleReference = await moduleReference;

    if (visitedModuleReferences.has(resolvedModuleReference)) {
      return;
    }
    visitedModuleReferences.add(resolvedModuleReference);

    const dynamicMetadata = typeof resolvedModuleReference === 'function' ? undefined : resolvedModuleReference;
    const moduleType = getModuleType(resolvedModuleReference);
    const importedModuleReferences = await Promise.all([
      ...readModuleImports(moduleType),
      ...(dynamicMetadata?.imports ?? []),
    ]);

    moduleContexts.push({
      moduleType,
      moduleReference: resolvedModuleReference,
      importedModuleReferences,
      controllerTypes: mergeClassMetadata(moduleType, 'controllers', dynamicMetadata),
      providerTypes: mergeProviderMetadata(moduleType, dynamicMetadata),
      exportTypes: mergeClassMetadata(moduleType, 'exports', dynamicMetadata),
      providers: new Map<InjectionToken, unknown>(),
      moduleInstance: undefined,
      isGlobal: dynamicMetadata?.global === true || Reflect.getMetadata(GLOBAL_MODULE_METADATA, moduleType) === true,
    });

    for (const importedModuleReference of importedModuleReferences) {
      await visit(importedModuleReference);
    }
  };

  await visit(rootModuleType);

  const globalModuleReferences = moduleContexts
    .filter((context) => context.isGlobal)
    .map((context) => context.moduleReference);

  for (const context of moduleContexts) {
    for (const globalModuleReference of globalModuleReferences) {
      const alreadyImported = context.importedModuleReferences.includes(globalModuleReference);

      if (context.moduleReference === globalModuleReference || alreadyImported) {
        continue;
      }

      context.importedModuleReferences.push(globalModuleReference);
    }
  }

  return moduleContexts;
}

function resolveProvider(
  context: ModuleContext,
  providerType: Function | string | symbol,
  moduleContexts: ModuleContext[],
): object | undefined {
  if (context.providers.has(providerType)) {
    const localProvider = context.providers.get(providerType);
    if (typeof localProvider === 'object' && localProvider !== null) {
      return localProvider;
    }

    const name = typeof providerType === 'function' ? providerType.name : String(providerType);
    throw new Error(`${context.moduleType.name} 的 ${name} Provider 实例不是对象`);
  }

  // 字符串 / Symbol token 暂不支持从导入模块 exports 中解析
  if (typeof providerType !== 'function') {
    return undefined;
  }

  for (const importedModuleReference of context.importedModuleReferences) {
    const importedContext = moduleContexts.find((candidate) => candidate.moduleReference === importedModuleReference);

    if (importedContext === undefined) {
      throw new Error(`${context.moduleType.name} 导入的模块上下文未能收集`);
    }

    const exportedProvider = findExportedProvider(importedContext, providerType, moduleContexts);
    if (exportedProvider !== undefined) {
      return exportedProvider;
    }
  }

  return undefined;
}

function findExportedProvider(
  moduleContext: ModuleContext,
  providerType: Function,
  moduleContexts: ModuleContext[],
  visitedModuleReferences: Set<ModuleReference> = new Set<ModuleReference>(),
): object | undefined {
  if (visitedModuleReferences.has(moduleContext.moduleReference)) {
    return undefined;
  }
  visitedModuleReferences.add(moduleContext.moduleReference);

  if (moduleContext.exportTypes.includes(providerType)) {
    if (!moduleContext.providers.has(providerType)) {
      throw new Error(`${moduleContext.moduleType.name} 导出了 ${providerType.name}，但没有对应的 Provider 实例`);
    }

    const exportedProvider = moduleContext.providers.get(providerType);
    if (typeof exportedProvider !== 'object' || exportedProvider === null) {
      throw new Error(`${moduleContext.moduleType.name} 导出的 ${providerType.name} Provider 实例不是对象`);
    }

    return exportedProvider;
  }

  for (const importedModuleReference of moduleContext.importedModuleReferences) {
    if (!moduleContext.exportTypes.includes(getModuleType(importedModuleReference))) {
      continue;
    }

    const importedContext = moduleContexts.find((candidate) => candidate.moduleReference === importedModuleReference);
    if (importedContext === undefined) {
      throw new Error(`${moduleContext.moduleType.name} 再导出的模块上下文未能收集`);
    }

    const exportedProvider = findExportedProvider(
      importedContext,
      providerType,
      moduleContexts,
      visitedModuleReferences,
    );
    if (exportedProvider !== undefined) {
      return exportedProvider;
    }
  }

  return undefined;
}

function readConstructorDependencies(controllerType: Function): Function[] {
  const value: unknown = Reflect.getMetadata('design:paramtypes', controllerType);
  if (value === undefined) {
    return [];
  }
  if (Array.isArray(value) && value.every((item): item is Function => typeof item === 'function')) {
    return value;
  }
  throw new Error(`${controllerType.name} 的构造函数依赖元数据无效`);
}

type SelfDeclaredDependency = {
  index: number;
  param: InjectionToken;
};

function readProviderConstructorDependencies(providerType: Function): InjectionToken[] {
  const dependencies: InjectionToken[] = [...readConstructorDependencies(providerType)];
  const value: SelfDeclaredDependency[] | undefined = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, providerType);

  if (value === undefined) {
    return dependencies;
  }

  for (const { index, param } of value) {
    // 用 @Inject() 提供的 token 覆盖该参数的反射类型。
    dependencies[index] = param;
  }

  return dependencies;
}

function readOptionalDependencies(controllerType: Function): number[] {
  const value: unknown = Reflect.getMetadata(OPTIONAL_DEPS_METADATA, controllerType);

  if (value === undefined) {
    return [];
  }

  if (Array.isArray(value) && value.every((item): item is number => Number.isInteger(item) && item >= 0)) {
    return value;
  }

  throw new Error(`${controllerType.name} 的可选依赖元数据无效`);
}

type PropertyDependency = {
  key: string | symbol;
  type: Function;
};

function readPropertyDependencies(controllerType: Function): PropertyDependency[] {
  const value: unknown = Reflect.getMetadata(PROPERTY_DEPS_METADATA, controllerType);

  if (value === undefined) {
    return [];
  }

  if (Array.isArray(value) && value.every(isPropertyDependency)) {
    return value;
  }

  throw new Error(`${controllerType.name} 的属性依赖元数据无效`);
}

function isPropertyDependency(value: unknown): value is PropertyDependency {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return (
    'key' in value &&
    (typeof value.key === 'string' || typeof value.key === 'symbol') &&
    'type' in value &&
    typeof value.type === 'function'
  );
}

function applyPropertyDependencies(
  instanceType: Function,
  instance: object,
  context: ModuleContext,
  moduleContexts: ModuleContext[],
): void {
  for (const { key, type } of readPropertyDependencies(instanceType)) {
    const dependency = resolveProvider(context, type, moduleContexts);
    if (dependency === undefined) {
      throw new Error(
        `${instanceType.name} 属性依赖的 ${type.name} 未在 ${context.moduleType.name} 的 providers 或直接导入模块 exports 中注册`,
      );
    }

    // 把查找到的 Provider 实例赋给标记了 @Inject() 的属性。
    Object.assign(instance, { [key]: dependency });
  }
}
