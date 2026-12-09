/** 扫描控制器路由元数据，组合路径并注册到 HTTP 适配器。 */

import 'reflect-metadata';
import {
  CONTROLLER_WATERMARK,
  EXCEPTION_FILTERS_METADATA,
  FILTER_CATCH_EXCEPTIONS,
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  PARAM_DECORATORS_METADATA,
  PIPES_METADATA,
  HTTP_CODE_METADATA,
  HOST_METADATA,
  HEADERS_METADATA,
  REDIRECT_METADATA,
} from '../../common/constants.js';
import { RequestMethod } from '../../common/enums/request-method.enum.js';
import { RouterResponseController } from './router-response-controller.js';
import { ExecutionContextHost } from '../helpers/execution-context-host.js';
import {
  ForbiddenException,
  Logger,
  type ArgumentMetadata,
  type CanActivate,
  type ExceptionFilter,
  type PipeTransform,
} from '../../common/index.js';
import { BaseExceptionFilter, type ExceptionFilterAdapter } from '../exceptions/base-exception-filter.js';

interface RouteDefinition {
  methodName: string;
  method: RequestMethod;
  path: string | string[];
  callback: Function;
  target: object;
}

interface DiscoveredRoute {
  controller: object;
  methodName: string;
  method: RequestMethod;
  path: string;
  callback: Function;
  target: object;
  host?: string;
}

interface ParamDecoratorInfo {
  decorator: string;
  options?: {
    name?: string;
    passthrough?: boolean;
    pipes?: unknown[];
    schema?: unknown;
  };
}

interface ParamResolverContext {
  request: unknown;
  response: unknown;
  next: unknown;
}

type ParamResolver = (context: ParamResolverContext, name?: string) => unknown;

const PARAM_RESOLVERS: Partial<Record<string, ParamResolver>> = {
  Res: ({ response }) => response,
  Req: ({ request }) => request,
  Next: ({ next }) => next,
  Param: ({ request }, name) => {
    const params = (request as { params: Record<string, string> }).params;
    return getNamedValue(params, name);
  },
  Query: ({ request }, name) => {
    const query = (request as { query: Record<string, string> }).query;
    return getNamedValue(query, name);
  },
  Body: ({ request }, name) => {
    const body = (
      request as {
        body: Record<string, unknown> | null | undefined;
      }
    ).body;

    if (name === undefined || body === undefined || body === null) {
      return body;
    }

    return body[name];
  },
  Headers: ({ request }, name) => {
    const headers = (
      request as {
        headers: Record<string, string | string[] | undefined>;
      }
    ).headers;

    return name === undefined ? headers : headers[name.toLowerCase()];
  },
  Ip: ({ request }) => (request as { ip: string }).ip,
  HostParam: ({ request }, name) => {
    const hosts = (request as { hosts?: Record<string, string> }).hosts;
    return hosts === undefined ? undefined : getNamedValue(hosts, name);
  },
  Session: ({ request }) => (request as { session?: unknown }).session,
  // cookie-parser 会把解析结果放到 request.cookies；没有该 middleware 时为 undefined。
  Cookies: ({ request }, name) => {
    const cookies = (request as { cookies?: Record<string, string> }).cookies;
    return cookies === undefined ? undefined : getNamedValue(cookies, name);
  },
  // cookie-parser 在配置了 secret 时，把验证通过的签名 Cookie 放到 request.signedCookies。
  SignedCookies: ({ request }, name) => {
    const signedCookies = (request as { signedCookies?: Record<string, string> }).signedCookies;
    return signedCookies === undefined ? undefined : getNamedValue(signedCookies, name);
  },
  // 官方做法：body-parser 的 verify 回调把原始 Buffer 存到 request.rawBody；未开启 rawBody 时为 undefined。
  RawBody: ({ request }) => (request as { rawBody?: Buffer }).rawBody,
};

function getNamedValue<T>(source: Record<string, T>, name?: string): unknown {
  return name === undefined ? source : source[name];
}

export class RouterExplorer {
  private readonly logger = new Logger(RouterExplorer.name);

  constructor(
    private readonly globalFilters: Array<ExceptionFilter | Function>,
    private readonly applicationRef: ExceptionFilterAdapter,
    private readonly globalPipes: Array<PipeTransform | Function> = [],
    private readonly globalGuards: Array<CanActivate | Function> = [],
  ) {}

  /** 读取 @Controller() 设置的路径前缀。 */
  explore(controller: object): string[] {
    const controllerType = controller.constructor;
    const isController = Reflect.getMetadata(CONTROLLER_WATERMARK, controllerType);

    if (!isController) {
      throw new Error(`${controllerType.name} 缺少 @Controller() 装饰器`);
    }

    const controllerPath: unknown = Reflect.getMetadata(PATH_METADATA, controllerType);

    if (typeof controllerPath === 'string') {
      return [controllerPath];
    }

    if (Array.isArray(controllerPath) && controllerPath.every((path): path is string => typeof path === 'string')) {
      return controllerPath;
    }

    throw new Error(`${controllerType.name} 的控制器路径必须是字符串或字符串数组`);
  }

  /** 收集控制器中声明了 HTTP 方法元数据的方法。 */
  scanMethods(controller: object): RouteDefinition[] {
    const prototype = Object.getPrototypeOf(controller) as object;
    const routes: RouteDefinition[] = [];

    for (const methodName of Object.getOwnPropertyNames(prototype)) {
      if (methodName === 'constructor') {
        continue;
      }

      const callback: unknown = Reflect.get(prototype, methodName);
      if (typeof callback !== 'function') {
        continue;
      }

      const methodValue: unknown = Reflect.getMetadata(METHOD_METADATA, callback);
      if (methodValue === undefined) {
        continue;
      }
      if (!isRequestMethod(methodValue)) {
        throw new Error(`${methodName} 的 HTTP 方法元数据无效`);
      }

      const pathValue: unknown = Reflect.getMetadata(PATH_METADATA, callback);
      let path: string | string[];
      if (typeof pathValue === 'string') {
        path = pathValue;
      } else if (Array.isArray(pathValue) && pathValue.every((item): item is string => typeof item === 'string')) {
        path = pathValue;
      } else {
        throw new Error(`${methodName} 的路由路径元数据无效`);
      }

      routes.push({
        methodName,
        method: methodValue,
        path,
        callback,
        target: prototype,
      });
    }

    return routes;
  }

  /** 组合控制器前缀和方法路径，生成完整路由。 */
  getRoutes(controller: object): DiscoveredRoute[] {
    const controllerPaths = this.explore(controller);
    const methodDefinitions = this.scanMethods(controller);
    const hostValue: unknown = Reflect.getMetadata(HOST_METADATA, controller.constructor);

    if (hostValue !== undefined && typeof hostValue !== 'string') {
      throw new Error('控制器的 host 元数据必须是字符串');
    }

    const host = hostValue;
    const routes: DiscoveredRoute[] = [];

    for (const controllerPath of controllerPaths) {
      for (const definition of methodDefinitions) {
        const methodPaths = Array.isArray(definition.path) ? definition.path : [definition.path];

        for (const methodPath of methodPaths) {
          const segments = [controllerPath, methodPath].map((path) => path.replace(/^\/+|\/+$/g, '')).filter(Boolean);

          const path = segments.length === 0 ? '/' : `/${segments.join('/')}`;

          routes.push({
            controller,
            methodName: definition.methodName,
            method: definition.method,
            path,
            callback: definition.callback,
            target: definition.target,
            host,
          });
        }
      }
    }

    return routes;
  }

  /** 注册路由，并连接参数注入与响应处理流程。 */
  registerRoutes(
    routes: DiscoveredRoute[],
    registerRoute: {
      get: (path: string, handler: Function) => unknown;
      post: (path: string, handler: Function) => unknown;
      put: (path: string, handler: Function) => unknown;
      delete: (path: string, handler: Function) => unknown;
      patch: (path: string, handler: Function) => unknown;
      options: (path: string, handler: Function) => unknown;
      head: (path: string, handler: Function) => unknown;
      query: (path: string, handler: Function) => unknown;
      all: (path: string, handler: Function) => unknown;
    },
    responseController: RouterResponseController,
  ): void {
    // 集中映射已支持的方法，避免新增 HTTP 方法时继续扩展条件链。
    const registerByMethod: Partial<Record<RequestMethod, (path: string, handler: Function) => unknown>> = {
      [RequestMethod.GET]: registerRoute.get,
      [RequestMethod.POST]: registerRoute.post,
      [RequestMethod.PUT]: registerRoute.put,
      [RequestMethod.DELETE]: registerRoute.delete,
      [RequestMethod.PATCH]: registerRoute.patch,
      [RequestMethod.OPTIONS]: registerRoute.options,
      [RequestMethod.HEAD]: registerRoute.head,
      [RequestMethod.QUERY]: registerRoute.query,
      [RequestMethod.ALL]: registerRoute.all,
    };

    for (const route of routes) {
      const register = registerByMethod[route.method];
      if (!register) {
        throw new Error(`当前路由注册器暂不支持 HTTP 方法：${route.method}`);
      }

      // 路由注册时读取一次方法参数的运行时类型。
      const parameterTypesValue: unknown = Reflect.getMetadata('design:paramtypes', route.target, route.methodName);
      const parameterTypes = Array.isArray(parameterTypesValue) ? parameterTypesValue : [];

      // 按官方执行顺序，在每次请求调用控制器前确定并设置状态码。
      const httpCode: number | undefined = Reflect.getMetadata(HTTP_CODE_METADATA, route.callback);

      // 只把显式状态码或 POST 默认码传给最终 reply，避免覆盖 passthrough 中手动设置的状态。
      const replyStatusCode = httpCode ?? (route.method === RequestMethod.POST ? 201 : undefined);
      // 控制器执行前仍要有 HTTP 默认状态；POST 默认 201，其余方法默认 200。
      const statusCodeBeforeHandler = replyStatusCode ?? 200;

      register(route.path, async (request: unknown, response: unknown, next: unknown) => {
        try {
          if (route.host !== undefined) {
            const hostParams = extractHostParams(route.host, request);

            if (hostParams === undefined) {
              (next as () => void)();
              return;
            }

            (request as { hosts?: Record<string, string> }).hosts = hostParams;
          }

          // Guard 在管道之前执行：canActivate 返回 false 时抛 ForbiddenException，交给异常过滤器层。
          // 与官方一致：全局 → Controller 级 → 方法级。
          const controllerGuards = (Reflect.getMetadata(GUARDS_METADATA, route.controller.constructor) ?? []) as Array<
            CanActivate | Function
          >;
          const methodGuards = (Reflect.getMetadata(GUARDS_METADATA, route.callback) ?? []) as Array<
            CanActivate | Function
          >;
          const guards = [...this.globalGuards, ...controllerGuards, ...methodGuards];
          if (guards.length > 0) {
            const guardContext = new ExecutionContextHost(
              [request, response, next],
              route.controller.constructor,
              route.callback,
            );

            for (const guard of guards) {
              // 当前按请求实例化；类绑定的 DI 与实例复用留到 Binding guards。
              const instance =
                typeof guard === 'function' ? new (guard as new () => CanActivate)() : (guard as CanActivate);

              const allowed = await instance.canActivate(guardContext);
              if (!allowed) {
                throw new ForbiddenException();
              }
            }
          }

          // 状态码和 @Header 元数据都在调用控制器前应用到当前响应。
          responseController.setStatus(response, statusCodeBeforeHandler);

          const responseHeaders: Array<{ name: string; value: string }> =
            Reflect.getMetadata(HEADERS_METADATA, route.callback) ?? [];
          responseController.setHeaders(response, responseHeaders);

          const paramDecorators = (Reflect.getOwnMetadata(PARAM_DECORATORS_METADATA, route.target, route.methodName) ||
            {}) as Record<number, ParamDecoratorInfo>;
          const args: any[] = [];
          // 方法级 @UsePipes() 的管道，先于参数级管道执行。
          const methodPipes = (Reflect.getMetadata(PIPES_METADATA, route.callback) ?? []) as Array<
            PipeTransform | Function
          >;

          for (const [paramIndex, paramInfo] of Object.entries(paramDecorators)) {
            const resolve = PARAM_RESOLVERS[paramInfo.decorator];
            if (!resolve) {
              throw new Error(`当前不支持参数装饰器：${paramInfo.decorator}`);
            }

            let value = resolve({ request, response, next }, paramInfo.options?.name);

            // 方法级管道先执行，再执行参数上声明的管道。
            for (const pipe of [...this.globalPipes, ...methodPipes, ...(paramInfo.options?.pipes ?? [])]) {
              // 管道可以是类（需要实例化）或已经创建好的实例。
              const instance =
                typeof pipe === 'function' ? new (pipe as new () => PipeTransform)() : (pipe as PipeTransform);
              // 完整参数元数据：来源类型、装饰器名称、运行时类型与 schema。
              value = await instance.transform(value, {
                type: getArgumentType(paramInfo.decorator),
                data: paramInfo.options?.name,
                metatype: parameterTypes[Number(paramIndex)],
                schema: paramInfo.options?.schema,
              });
            }

            args[Number(paramIndex)] = value;
          }

          // 使用收集路由时保存的控制器实例调用处理器。
          // 先等待 Promise，再把 Observable 转成最终值，供后续响应分支共用。
          const handlerResult = await route.callback.call(route.controller, ...args);
          const result = await responseController.transformToResult(handlerResult);

          const redirectMetadata: { url: string; statusCode?: number } | undefined = Reflect.getMetadata(
            REDIRECT_METADATA,
            route.callback,
          );

          if (redirectMetadata) {
            // 有重定向配置时走重定向响应，不再走普通 reply。
            return responseController.redirect(result, response, redirectMetadata);
          }

          return responseController.apply(result, response, replyStatusCode, paramDecorators);
        } catch (error) {
          // 方法级 / Controller 级 / 全局过滤器优先
          const filter = this.selectFilter(route.controller, route.callback, error);
          const host = new ExecutionContextHost([request, response, next]);

          if (filter) {
            filter.catch(error, host);
            return;
          }

          // 没有自定义过滤器时走默认异常处理基类
          return new BaseExceptionFilter(this.applicationRef).catch(error, host);
        }
      });
      // 适配器成功注册后，记录 HTTP 方法与完整路径。
      this.logger.log(`Mapped {${route.path}, ${RequestMethod[route.method]}} route`);
    }
  }

  /** 从方法级与 Controller 级 @UseFilters 元数据中选出第一个匹配当前异常的过滤器。 */
  private selectFilter(controller: object, callback: Function, error: unknown): ExceptionFilter | undefined {
    const methodFilters = (Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, callback) ?? []) as Array<
      ExceptionFilter | Function
    >;
    const controllerFilters = (Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, controller.constructor) ?? []) as Array<
      ExceptionFilter | Function
    >;

    // 与官方一致：先按全局 > Controller > 方法拼接，再整体反转；
    // 结果是方法级优先，且同一层里后声明的过滤器优先。
    const filters = [...this.globalFilters, ...controllerFilters, ...methodFilters].reverse();

    return this.pickFilter(filters, error);
  }

  /** 只从全局过滤器中选出匹配当前异常的过滤器（Middleware 异常使用）。 */
  selectGlobalFilter(error: unknown): ExceptionFilter | undefined {
    return this.pickFilter([...this.globalFilters].reverse(), error);
  }

  /** 在给定过滤器列表中选出第一个 @Catch 匹配的实例。 */
  private pickFilter(filters: Array<ExceptionFilter | Function>, error: unknown): ExceptionFilter | undefined {
    for (const filter of filters) {
      const filterType = typeof filter === 'function' ? filter : filter.constructor;
      const catchTypes: Function[] = Reflect.getMetadata(FILTER_CATCH_EXCEPTIONS, filterType) ?? [];

      // 未声明 @Catch 类型时按官方语义捕获所有异常
      if (catchTypes.length === 0 || catchTypes.some((type) => error instanceof type)) {
        return typeof filter === 'function'
          ? new (filter as new (applicationRef?: ExceptionFilterAdapter) => ExceptionFilter)(this.applicationRef)
          : filter;
      }
    }

    return undefined;
  }
}

function getArgumentType(decorator: string): ArgumentMetadata['type'] {
  switch (decorator) {
    case 'Param':
      return 'param';
    case 'Query':
      return 'query';
    case 'Body':
      return 'body';
    default:
      return 'custom';
  }
}

function extractHostParams(host: string, request: unknown): Record<string, string> | undefined {
  const hostname = (request as { hostname?: unknown }).hostname;

  if (typeof hostname !== 'string') {
    return undefined;
  }

  const expectedParts = host.toLowerCase().split('.');
  const actualParts = hostname.toLowerCase().split('.');

  if (expectedParts.length !== actualParts.length) {
    return undefined;
  }

  const hostParams: Record<string, string> = {};

  for (const [index, expectedPart] of expectedParts.entries()) {
    const actualPart = actualParts[index];

    if (actualPart === undefined) {
      return undefined;
    }

    if (expectedPart.startsWith(':')) {
      const name = expectedPart.slice(1);

      if (name.length === 0 || actualPart.length === 0) {
        return undefined;
      }

      hostParams[name] = actualPart;
    } else if (expectedPart !== actualPart) {
      return undefined;
    }
  }

  return hostParams;
}

function isRequestMethod(value: unknown): value is RequestMethod {
  return (
    typeof value === 'number' &&
    Object.values(RequestMethod).some((method) => typeof method === 'number' && method === value)
  );
}
