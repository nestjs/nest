import type { DynamicModule, ForwardReference, Provider } from '@nestjs/common';
import { iterate } from 'iterare';
import { ApplicationConfig } from './application-config.js';
import {
  APP_FILTER,
  APP_GUARD,
  APP_INTERCEPTOR,
  APP_PIPE,
  ENHANCER_TOKEN_TO_SUBTYPE_MAP,
  MODULE_FILTER,
  MODULE_GUARD,
  MODULE_INTERCEPTOR,
  MODULE_PIPE,
} from './constants.js';
import { CircularDependencyException } from './errors/exceptions/circular-dependency.exception.js';
import { InvalidClassModuleException } from './errors/exceptions/invalid-class-module.exception.js';
import { InvalidModuleException } from './errors/exceptions/invalid-module.exception.js';
import { RequestScopedGlobalEnhancerException } from './errors/exceptions/request-scoped-global-enhancer.exception.js';
import { UndefinedModuleEntryException } from './errors/exceptions/undefined-module-entry.exception.js';
import { UndefinedModuleException } from './errors/exceptions/undefined-module.exception.js';
import { UninstantiatedGlobalEnhancerException } from './errors/exceptions/uninstantiated-global-enhancer.exception.js';
import {
  assertEnhancer,
  describeEnhancer,
  type EnhancerKind,
  warnOnInvalidFilter,
} from './helpers/assert-enhancer.js';
import { getParamsHost } from './helpers/class-ref-registry.js';
import { getClassScope } from './helpers/get-class-scope.js';
import { STATIC_CONTEXT } from './injector/constants.js';
import { NestContainer } from './injector/container.js';
import { InstanceWrapper } from './injector/instance-wrapper.js';
import { InternalCoreModuleFactory } from './injector/internal-core-module/internal-core-module-factory.js';
import { Module } from './injector/module.js';
import { TopologyTree } from './injector/topology-tree/topology-tree.js';
import { GraphInspector } from './inspector/graph-inspector.js';
import { UuidFactory } from './inspector/uuid-factory.js';
import { ModuleDefinition } from './interfaces/module-definition.interface.js';
import { ModuleOverride } from './interfaces/module-override.interface.js';
import { MetadataScanner } from './metadata-scanner.js';
import {
  CATCH_WATERMARK,
  CONTROLLER_WATERMARK,
  ENHANCER_KEY_TO_SUBTYPE_MAP,
  EXCEPTION_FILTERS_METADATA,
  type EnhancerSubtype,
  GUARDS_METADATA,
  INJECTABLE_WATERMARK,
  INTERCEPTORS_METADATA,
  MODULE_METADATA,
  PIPES_METADATA,
  ROUTE_ARGS_METADATA,
  type Controller,
  type Injectable,
  isFunction,
  isNil,
  isUndefined,
} from '@nestjs/common/internal';
import {
  type CanActivate,
  type ClassProvider,
  type ExceptionFilter,
  type ExistingProvider,
  type FactoryProvider,
  type InjectionToken,
  Logger,
  type NestInterceptor,
  type PipeTransform,
  Scope,
  type Type,
  type ValueProvider,
} from '@nestjs/common';

interface ApplicationProviderWrapper {
  moduleKey: string;
  providerKey: string;
  type: InjectionToken;
  scope?: Scope;
}

interface ModulesScanParameters {
  moduleDefinition: ModuleDefinition;
  scope?: Type<unknown>[];
  ctxRegistry?: (ForwardReference | DynamicModule | Type<unknown>)[];
  overrides?: ModuleOverride[];
  lazy?: boolean;
  insertedModules?: Module[];
}

const ENHANCER_KIND_BY_TOKEN: Record<string, EnhancerKind> = {
  [APP_GUARD]: 'guard',
  [APP_INTERCEPTOR]: 'interceptor',
  [APP_PIPE]: 'pipe',
  [MODULE_GUARD]: 'guard',
  [MODULE_INTERCEPTOR]: 'interceptor',
  [MODULE_PIPE]: 'pipe',
};

// Tokens whose enhancers apply to one module only (see #17962).
const MODULE_SCOPED_ENHANCER_TOKENS = new Set<string>([
  MODULE_GUARD,
  MODULE_INTERCEPTOR,
  MODULE_PIPE,
  MODULE_FILTER,
]);

export class DependenciesScanner {
  private readonly logger = new Logger(DependenciesScanner.name, {
    timestamp: true,
  });
  private readonly applicationProvidersApplyMap: ApplicationProviderWrapper[] =
    [];
  // The scoped global enhancers of the eagerly scanned modules, which are the
  // ones `applyApplicationProviders` goes on to apply. A lazily loaded module
  // declares its own too, and those never reach the application config.
  private scopedEnhancers: { wrapper: InstanceWrapper; moduleRef?: Module }[] =
    [];

  constructor(
    private readonly container: NestContainer,
    private readonly metadataScanner: MetadataScanner,
    private readonly graphInspector: GraphInspector,
    private readonly applicationConfig = new ApplicationConfig(),
  ) {}

  public async scan(
    module: Type<any>,
    options?: { overrides?: ModuleOverride[] },
  ) {
    await this.registerCoreModule(options?.overrides);
    await this.scanForModules({
      moduleDefinition: module,
      overrides: options?.overrides,
    });
    await this.scanModulesForDependencies(
      this.container.getModules(),
      options?.overrides,
    );
    this.addScopedEnhancersMetadata();

    // Modules distance calculation should be done after all modules are scanned
    // but before global modules are registered (linked to all modules).
    // Global modules have their distance set to MAX anyway.
    this.calculateModulesDistance();

    this.container.bindGlobalScope();
  }

  public async scanForModules({
    moduleDefinition,
    lazy,
    scope = [],
    ctxRegistry = [],
    overrides = [],
    insertedModules,
  }: ModulesScanParameters): Promise<Module[]> {
    const { moduleRef: moduleInstance, inserted: moduleInserted } =
      (await this.insertOrOverrideModule(
        moduleDefinition,
        overrides,
        scope,
        insertedModules,
      )) ?? {};

    if (lazy && !moduleInserted && moduleInstance?.isInstantiated) {
      return [];
    }

    moduleDefinition =
      this.getOverrideModuleByModule(moduleDefinition, overrides)?.newModule ??
      moduleDefinition;

    moduleDefinition =
      moduleDefinition instanceof Promise
        ? await moduleDefinition
        : moduleDefinition;

    ctxRegistry.push(moduleDefinition);

    if (this.isForwardReference(moduleDefinition)) {
      moduleDefinition = this.resolveForwardReference(
        moduleDefinition as ForwardReference,
      );
    }
    const modules = !this.isDynamicModule(
      moduleDefinition as Type<any> | DynamicModule,
    )
      ? this.reflectMetadata(
          MODULE_METADATA.IMPORTS,
          moduleDefinition as Type<any>,
        )
      : [
          ...this.reflectMetadata(
            MODULE_METADATA.IMPORTS,
            (moduleDefinition as DynamicModule).module,
          ),
          ...((moduleDefinition as DynamicModule).imports || []),
        ];

    let registeredModuleRefs: Module[] = [];
    for (const [index, innerModule] of modules.entries()) {
      // In case of a circular dependency (ES module system), JavaScript will resolve the type to `undefined`.
      if (innerModule === undefined) {
        throw new UndefinedModuleException(moduleDefinition, index, scope);
      }
      if (!innerModule) {
        throw new InvalidModuleException(
          moduleDefinition,
          index,
          scope,
          innerModule,
        );
      }
      if (ctxRegistry.includes(innerModule)) {
        continue;
      }
      const moduleRefs = await this.scanForModules({
        moduleDefinition: innerModule,
        scope: ([] as Array<Type>).concat(scope, moduleDefinition as Type),
        ctxRegistry,
        overrides,
        lazy,
        insertedModules,
      });
      registeredModuleRefs = registeredModuleRefs.concat(moduleRefs);
    }
    if (!moduleInstance) {
      return registeredModuleRefs;
    }

    if (lazy) {
      this.container.bindGlobalsToImports(moduleInstance);
    }
    return [moduleInstance].concat(registeredModuleRefs);
  }

  public async insertModule(
    moduleDefinition: any,
    scope: Type<unknown>[],
    insertedModules?: Module[],
  ): Promise<
    | {
        moduleRef: Module;
        inserted: boolean;
      }
    | undefined
  > {
    const moduleToAdd = this.isForwardReference(moduleDefinition)
      ? this.resolveForwardReference(moduleDefinition)
      : moduleDefinition;

    if (this.isInjectable(moduleToAdd)) {
      throw new InvalidClassModuleException(
        moduleDefinition,
        scope,
        'provider',
      );
    }
    if (this.isController(moduleToAdd)) {
      throw new InvalidClassModuleException(
        moduleDefinition,
        scope,
        'controller',
      );
    }
    if (this.isExceptionFilter(moduleToAdd)) {
      throw new InvalidClassModuleException(moduleDefinition, scope, 'filter');
    }

    return this.container.addModule(moduleToAdd, scope, insertedModules);
  }

  public removeModules(modules: Iterable<Module>) {
    this.container.removeModules(modules);
  }

  public applyReplacements(modules: Map<string, Module>) {
    this.container.applyReplacements(modules);
  }

  public async scanModulesForDependencies(
    modules: Map<string, Module> = this.container.getModules(),
    overrides: ModuleOverride[] = [],
  ) {
    for (const [token, { metatype }] of modules) {
      await this.reflectImports(metatype, token, metatype.name);
      this.reflectProviders(metatype, token);
      this.reflectControllers(metatype, token);
      this.reflectExports(metatype, token, overrides);
    }
  }

  public async reflectImports(
    module: Type<unknown>,
    token: string,
    context: string,
  ) {
    const modules = [
      ...this.reflectMetadata(MODULE_METADATA.IMPORTS, module),
      ...this.container.getDynamicMetadataByToken(
        token,
        MODULE_METADATA.IMPORTS as 'imports',
      )!,
    ];
    for (const related of modules) {
      await this.insertImport(related, token, context);
    }
  }

  public reflectProviders(module: Type<any>, token: string) {
    const providers = [
      ...this.reflectMetadata(MODULE_METADATA.PROVIDERS, module),
      ...this.container.getDynamicMetadataByToken(
        token,
        MODULE_METADATA.PROVIDERS as 'providers',
      )!,
    ];
    const applyProvidersKeys = Object.keys(this.getApplyProvidersMap());
    providers.forEach((provider, index) => {
      if (provider === undefined) {
        throw new UndefinedModuleEntryException(module, 'providers', index);
      }
      this.insertProvider(provider, token);
      if (!this.isCustomProvider(provider)) {
        return this.reflectDynamicMetadata(provider, token);
      }
      // The enhancers of the class behind a class provider (e.g., a gateway
      // registered as `{ provide, useClass }`) are bound to its token.
      const { provide, useClass } = provider as ClassProvider;
      if (!applyProvidersKeys.includes(provide as string)) {
        this.reflectDynamicMetadata(useClass, token, provide);
      }
    });
  }

  public reflectControllers(module: Type<any>, token: string) {
    const controllers = [
      ...this.reflectMetadata(MODULE_METADATA.CONTROLLERS, module),
      ...this.container.getDynamicMetadataByToken(
        token,
        MODULE_METADATA.CONTROLLERS as 'controllers',
      )!,
    ];
    controllers.forEach((item, index) => {
      if (item === undefined) {
        throw new UndefinedModuleEntryException(module, 'controllers', index);
      }
      this.insertController(item, token);
      this.reflectDynamicMetadata(item, token);
    });
  }

  public reflectDynamicMetadata(
    cls: Type<Injectable>,
    token: string,
    hostToken: InjectionToken = cls,
  ) {
    if (!cls || !cls.prototype) {
      return;
    }
    this.reflectInjectables(cls, token, GUARDS_METADATA, hostToken);
    this.reflectInjectables(cls, token, INTERCEPTORS_METADATA, hostToken);
    this.reflectInjectables(cls, token, EXCEPTION_FILTERS_METADATA, hostToken);
    this.reflectInjectables(cls, token, PIPES_METADATA, hostToken);
    this.reflectParamInjectables(cls, token, ROUTE_ARGS_METADATA, hostToken);
  }

  public reflectExports(
    module: Type<unknown>,
    token: string,
    overrides: ModuleOverride[] = [],
  ) {
    const exports = [
      ...this.reflectMetadata(MODULE_METADATA.EXPORTS, module),
      ...this.container.getDynamicMetadataByToken(
        token,
        MODULE_METADATA.EXPORTS as 'exports',
      )!,
    ];
    exports.forEach((exportedProvider, index) => {
      if (exportedProvider === undefined) {
        throw new UndefinedModuleEntryException(module, 'exports', index);
      }
      // An overridden module is imported as the module that replaced it
      const moduleToExport =
        this.getOverrideModuleByModule(exportedProvider, overrides)
          ?.newModule ?? exportedProvider;
      this.insertExportedProviderOrModule(moduleToExport, token);
    });
  }

  public reflectInjectables(
    component: Type<Injectable>,
    token: string,
    metadataKey: string,
    hostToken: InjectionToken = component,
  ) {
    const controllerInjectables = this.reflectMetadata<Type<Injectable>>(
      metadataKey,
      component,
    );
    const methodInjectables = this.metadataScanner
      .getAllMethodNames(component.prototype)
      .reduce(
        (acc, method) => {
          const methodInjectable = this.reflectKeyMetadata(
            component,
            metadataKey,
            method,
          );

          if (methodInjectable) {
            acc.push(methodInjectable);
          }

          return acc;
        },
        [] as Array<{
          methodKey: string;
          metadata: Type<Injectable>[];
        }>,
      );

    controllerInjectables.forEach(injectable =>
      this.insertInjectable(
        injectable,
        token,
        hostToken,
        ENHANCER_KEY_TO_SUBTYPE_MAP[metadataKey],
      ),
    );
    methodInjectables.forEach(methodInjectable => {
      methodInjectable.metadata.forEach(injectable =>
        this.insertInjectable(
          injectable,
          token,
          hostToken,
          ENHANCER_KEY_TO_SUBTYPE_MAP[metadataKey],
          methodInjectable.methodKey,
        ),
      );
    });
  }

  public reflectParamInjectables(
    component: Type<Injectable>,
    token: string,
    metadataKey: string,
    hostToken: InjectionToken = component,
  ) {
    const paramsMethods = this.metadataScanner.getAllMethodNames(
      component.prototype,
    );

    paramsMethods.forEach(methodKey => {
      const metadata: Record<
        string,
        {
          index: number;
          data: unknown;
          pipes: Array<Type<PipeTransform> | PipeTransform>;
        }
      > = Reflect.getMetadata(
        metadataKey,
        getParamsHost(component, methodKey),
        methodKey,
      );

      if (!metadata) {
        return;
      }

      const params = Object.values(metadata);
      params
        .map(item => item.pipes)
        .flat(1)
        .forEach(injectable =>
          this.insertInjectable(
            injectable,
            token,
            hostToken,
            'pipe',
            methodKey,
          ),
        );
    });
  }

  public reflectKeyMetadata(
    component: Type<Injectable>,
    key: string,
    methodKey: string,
  ): { methodKey: string; metadata: any } | undefined {
    let prototype = component.prototype;
    do {
      const descriptor = Reflect.getOwnPropertyDescriptor(prototype, methodKey);
      if (!descriptor) {
        continue;
      }
      const metadata = Reflect.getMetadata(key, descriptor.value);
      if (!metadata) {
        return;
      }
      return { methodKey, metadata };
    } while (
      (prototype = Reflect.getPrototypeOf(prototype)) &&
      prototype !== Object.prototype &&
      prototype
    );
    return undefined;
  }

  public calculateModulesDistance() {
    const modulesGenerator = this.container.getModules().values();
    // Skip "InternalCoreModule"
    // The second element is the actual root module
    modulesGenerator.next();

    const rootModule = modulesGenerator.next().value!;
    if (!rootModule) {
      return;
    }

    // Convert modules to an acyclic connected graph
    const tree = new TopologyTree(rootModule);
    tree.walk((moduleRef, depth) => {
      if (moduleRef.isGlobal) {
        return;
      }
      moduleRef.distance = depth;
    });
  }

  public async insertImport(related: any, token: string, context: string) {
    if (isUndefined(related)) {
      throw new CircularDependencyException(context);
    }
    if (this.isForwardReference(related)) {
      return this.container.addImport(
        this.resolveForwardReference(related),
        token,
      );
    }
    await this.container.addImport(related, token);
  }

  public isCustomProvider(
    provider: Provider,
  ): provider is
    ClassProvider | ValueProvider | FactoryProvider | ExistingProvider {
    return provider && !isNil((provider as any).provide);
  }

  public insertProvider(provider: Provider, token: string) {
    const isCustomProvider = this.isCustomProvider(provider);
    if (!isCustomProvider) {
      return this.container.addProvider(provider, token);
    }
    const applyProvidersMap = this.getApplyProvidersMap();
    const providersKeys = Object.keys(applyProvidersMap);
    const type = provider.provide;

    if (!providersKeys.includes(type as string)) {
      return this.container.addProvider(provider as any, token);
    }
    const uuid = UuidFactory.get(type.toString());
    const providerToken = `${type as string} (UUID: ${uuid})`;

    let scope = (provider as ClassProvider | FactoryProvider).scope;
    if (isNil(scope) && (provider as ClassProvider).useClass) {
      scope = getClassScope((provider as ClassProvider).useClass);
    }
    // An alias of a class takes the scope of that class, as with `useClass`.
    // Otherwise an alias of a request-scoped class is registered as a static
    // enhancer that never gets an instance.
    const existing = (provider as ExistingProvider).useExisting;
    if (isNil(scope) && isFunction(existing)) {
      scope = getClassScope(existing as Type<unknown>);
    }
    this.applicationProvidersApplyMap.push({
      type,
      moduleKey: token,
      providerKey: providerToken,
      scope,
    });

    const newProvider = {
      ...provider,
      provide: providerToken,
      scope,
    } as Provider;

    const enhancerSubtype =
      ENHANCER_TOKEN_TO_SUBTYPE_MAP[
        type as
          | typeof APP_GUARD
          | typeof APP_PIPE
          | typeof APP_FILTER
          | typeof APP_INTERCEPTOR
      ];
    const factoryOrClassProvider = newProvider as
      FactoryProvider | ClassProvider;
    if (this.isRequestOrTransient(factoryOrClassProvider.scope!)) {
      return this.container.addInjectable(newProvider, token, enhancerSubtype);
    }
    this.container.addProvider(newProvider, token, enhancerSubtype);
  }

  public insertInjectable(
    injectable: Type<Injectable> | object,
    token: string,
    host: InjectionToken,
    subtype: EnhancerSubtype,
    methodKey?: string,
  ) {
    if (isFunction(injectable)) {
      const instanceWrapper = this.container.addInjectable(
        injectable as Type,
        token,
        subtype,
        host,
      ) as InstanceWrapper;

      this.graphInspector.insertEnhancerMetadataCache({
        moduleToken: token,
        classRef: host,
        enhancerInstanceWrapper: instanceWrapper,
        targetNodeId: instanceWrapper.id,
        subtype,
        methodKey,
      });
      return instanceWrapper;
    } else {
      this.graphInspector.insertEnhancerMetadataCache({
        moduleToken: token,
        classRef: host,
        enhancerRef: injectable,
        methodKey,
        subtype,
      });
    }
  }

  public insertExportedProviderOrModule(
    toExport: ForwardReference | DynamicModule | Type<unknown>,
    token: string,
  ) {
    const fulfilledProvider = this.isForwardReference(toExport)
      ? this.resolveForwardReference(toExport)
      : toExport;
    this.container.addExportedProviderOrModule(fulfilledProvider, token);
  }

  public insertController(controller: Type<Controller>, token: string) {
    if (getClassScope(controller) === Scope.TRANSIENT) {
      // Nothing injects a controller, so a transient one is never constructed:
      // its handlers would run on an unconstructed instance
      this.logger.warn(
        `The controller "${controller.name}" is declared with "Scope.TRANSIENT", which controllers do not support. Use "Scope.DEFAULT" or "Scope.REQUEST" instead.`,
      );
    }
    this.container.addController(controller, token);
  }

  private insertOrOverrideModule(
    moduleDefinition: ModuleDefinition,
    overrides: ModuleOverride[],
    scope: Type<unknown>[],
    insertedModules?: Module[],
  ): Promise<
    | {
        moduleRef: Module;
        inserted: boolean;
      }
    | undefined
  > {
    const overrideModule = this.getOverrideModuleByModule(
      moduleDefinition,
      overrides,
    );
    if (overrideModule !== undefined) {
      return this.overrideModule(
        moduleDefinition,
        overrideModule.newModule,
        scope,
        insertedModules,
      );
    }

    return this.insertModule(moduleDefinition, scope, insertedModules);
  }

  private getOverrideModuleByModule(
    module: ModuleDefinition,
    overrides: ModuleOverride[],
  ): ModuleOverride | undefined {
    if (this.isForwardReference(module)) {
      const moduleRef = this.resolveForwardReference(module);
      return overrides.find(({ moduleToReplace }) => {
        return (
          moduleToReplace === moduleRef ||
          (this.isForwardReference(moduleToReplace) &&
            this.resolveForwardReference(moduleToReplace) === moduleRef)
        );
      });
    }

    return overrides.find(
      moduleToOverride => moduleToOverride.moduleToReplace === module,
    );
  }

  private async overrideModule(
    moduleToOverride: ModuleDefinition,
    newModule: ModuleDefinition,
    scope: Type<unknown>[],
    insertedModules?: Module[],
  ): Promise<
    | {
        moduleRef: Module;
        inserted: boolean;
      }
    | undefined
  > {
    return this.container.replaceModule(
      this.isForwardReference(moduleToOverride)
        ? this.resolveForwardReference(moduleToOverride)
        : moduleToOverride,
      this.isForwardReference(newModule)
        ? this.resolveForwardReference(newModule)
        : newModule,
      scope,
      insertedModules,
    );
  }

  public reflectMetadata<T = any>(
    metadataKey: string,
    metatype: Type<any>,
  ): T[] {
    return Reflect.getMetadata(metadataKey, metatype) || [];
  }

  public async registerCoreModule(overrides?: ModuleOverride[]) {
    const moduleDefinition = InternalCoreModuleFactory.create(
      this.container,
      this,
      this.container.getModuleCompiler(),
      this.container.getHttpAdapterHostRef(),
      this.graphInspector,
      overrides,
    );
    const [instance] = await this.scanForModules({
      moduleDefinition,
      overrides,
    });
    this.container.registerCoreModuleRef(instance);
  }

  /**
   * Add the request or transient globally scoped enhancers to the controllers
   * and entry providers of the given modules, or of every registered module
   * when none are given, which is also when those enhancers are collected.
   * Module-scoped (`MODULE_*`) enhancers are attached only to the controllers
   * and entry providers of the module that declares them.
   */
  public addScopedEnhancersMetadata(modules?: Map<string, Module>) {
    const modulesContainer = this.container.getModules();
    if (!modules) {
      this.scopedEnhancers = this.collectScopedEnhancers(modulesContainer);
    }

    const modulesToWire = modules ?? modulesContainer;
    iterate(modulesToWire.values()).forEach(moduleRef => {
      const enhancers = this.scopedEnhancers.filter(
        enhancer => !enhancer.moduleRef || enhancer.moduleRef === moduleRef,
      );
      if (!enhancers.length) {
        return;
      }
      iterate(
        Array.from<InstanceWrapper>(moduleRef.controllers.values()).concat(
          moduleRef.entryProviders,
        ),
      ).forEach(controllerOrEntryProvider =>
        enhancers.forEach(enhancer =>
          controllerOrEntryProvider.addEnhancerMetadata(enhancer.wrapper),
        ),
      );
    });
  }

  private collectScopedEnhancers(
    modulesContainer: Map<string, Module>,
  ): { wrapper: InstanceWrapper; moduleRef?: Module }[] {
    return iterate(this.applicationProvidersApplyMap)
      .filter(wrapper => this.isRequestOrTransient(wrapper.scope!))
      .map(({ moduleKey, providerKey, type }) => {
        const moduleRef = modulesContainer.get(moduleKey)!;
        return {
          wrapper: moduleRef.injectables.get(providerKey)!,
          ...(MODULE_SCOPED_ENHANCER_TOKENS.has(type as string)
            ? { moduleRef }
            : {}),
        };
      })
      .toArray();
  }

  public applyApplicationProviders() {
    const applyProvidersMap = this.getApplyProvidersMap();
    const applyRequestProvidersMap = this.getApplyRequestProvidersMap();

    const getInstanceWrapper = (
      moduleKey: string,
      providerKey: string,
      collectionKey: 'providers' | 'injectables',
    ) => {
      const modules = this.container.getModules();
      const collection = modules.get(moduleKey)![collectionKey];
      return collection.get(providerKey);
    };

    // Add global and module-scoped enhancers to the application config
    this.applicationProvidersApplyMap.forEach(
      ({ moduleKey, providerKey, type, scope }) => {
        let instanceWrapper: InstanceWrapper;
        if (this.isRequestOrTransient(scope!)) {
          instanceWrapper = getInstanceWrapper(
            moduleKey,
            providerKey,
            'injectables',
          )!;

          this.graphInspector.insertAttachedEnhancer(instanceWrapper);
          return applyRequestProvidersMap[type as string](
            instanceWrapper,
            moduleKey,
          );
        }
        instanceWrapper = getInstanceWrapper(
          moduleKey,
          providerKey,
          'providers',
        )!;
        this.graphInspector.insertAttachedEnhancer(instanceWrapper);
        // An enhancer registered as static whose dependency tree is
        // request-scoped has no usable static instance: an alias or a factory
        // has none, and a class has only a prototype whose constructor never
        // ran. Fail at startup instead of dropping it or running it half-built.
        // A static factory that returns nothing on purpose is still skipped.
        if (!instanceWrapper.isDependencyTreeStatic()) {
          const [kind, provider] =
            this.describeEnhancerProvider(instanceWrapper);
          throw new RequestScopedGlobalEnhancerException(
            type as string,
            provider,
            kind,
          );
        }
        // The same goes for a static enhancer that was never instantiated.
        if (
          !instanceWrapper.getInstanceByContextId(STATIC_CONTEXT).isResolved
        ) {
          const [, provider] = this.describeEnhancerProvider(instanceWrapper);
          throw new UninstantiatedGlobalEnhancerException(
            type as string,
            provider,
          );
        }
        const instance = instanceWrapper.instance;
        // A static factory that returns nothing on purpose is skipped
        if (!isNil(instance)) {
          const provider = instanceWrapper.metatype
            ? this.describeEnhancerProvider(instanceWrapper)[1]
            : 'useValue';
          const description = `${type as string} provider (${provider}) gives ${describeEnhancer(instance)}`;
          const kind = ENHANCER_KIND_BY_TOKEN[type as string];
          if (kind) {
            assertEnhancer(instance, kind, description);
          } else if (type === APP_FILTER || type === MODULE_FILTER) {
            warnOnInvalidFilter(instance, description);
          }
        }
        applyProvidersMap[type as string](instance, moduleKey);
      },
    );
  }

  private describeEnhancerProvider(
    wrapper: InstanceWrapper,
  ): ['useClass' | 'useExisting' | 'useFactory', string] {
    if (wrapper.isAlias) {
      const [target] = wrapper.inject ?? [];
      const name = isFunction(target) ? target.name : String(target);
      return ['useExisting', `useExisting: ${name}`];
    }
    if (isNil(wrapper.inject)) {
      return ['useClass', `useClass: ${wrapper.metatype!.name}`];
    }
    return ['useFactory', 'useFactory'];
  }

  public getApplyProvidersMap(): { [type: string]: Function } {
    return {
      [APP_INTERCEPTOR]: (interceptor: NestInterceptor) =>
        this.applicationConfig.addGlobalInterceptor(interceptor),
      [APP_PIPE]: (pipe: PipeTransform) =>
        this.applicationConfig.addGlobalPipe(pipe),
      [APP_GUARD]: (guard: CanActivate) =>
        this.applicationConfig.addGlobalGuard(guard),
      [APP_FILTER]: (filter: ExceptionFilter) =>
        this.applicationConfig.addGlobalFilter(filter),
      [MODULE_INTERCEPTOR]: (interceptor: NestInterceptor, moduleKey: string) =>
        this.applicationConfig.addModuleInterceptor(moduleKey, interceptor),
      [MODULE_PIPE]: (pipe: PipeTransform, moduleKey: string) =>
        this.applicationConfig.addModulePipe(moduleKey, pipe),
      [MODULE_GUARD]: (guard: CanActivate, moduleKey: string) =>
        this.applicationConfig.addModuleGuard(moduleKey, guard),
      [MODULE_FILTER]: (filter: ExceptionFilter, moduleKey: string) =>
        this.applicationConfig.addModuleFilter(moduleKey, filter),
    };
  }

  public getApplyRequestProvidersMap(): { [type: string]: Function } {
    return {
      [APP_INTERCEPTOR]: (interceptor: InstanceWrapper<NestInterceptor>) =>
        this.applicationConfig.addGlobalRequestInterceptor(interceptor),
      [APP_PIPE]: (pipe: InstanceWrapper<PipeTransform>) =>
        this.applicationConfig.addGlobalRequestPipe(pipe),
      [APP_GUARD]: (guard: InstanceWrapper<CanActivate>) =>
        this.applicationConfig.addGlobalRequestGuard(guard),
      [APP_FILTER]: (filter: InstanceWrapper<ExceptionFilter>) =>
        this.applicationConfig.addGlobalRequestFilter(filter),
      [MODULE_INTERCEPTOR]: (
        interceptor: InstanceWrapper<NestInterceptor>,
        moduleKey: string,
      ) =>
        this.applicationConfig.addModuleRequestInterceptor(
          moduleKey,
          interceptor,
        ),
      [MODULE_PIPE]: (
        pipe: InstanceWrapper<PipeTransform>,
        moduleKey: string,
      ) => this.applicationConfig.addModuleRequestPipe(moduleKey, pipe),
      [MODULE_GUARD]: (
        guard: InstanceWrapper<CanActivate>,
        moduleKey: string,
      ) => this.applicationConfig.addModuleRequestGuard(moduleKey, guard),
      [MODULE_FILTER]: (
        filter: InstanceWrapper<ExceptionFilter>,
        moduleKey: string,
      ) => this.applicationConfig.addModuleRequestFilter(moduleKey, filter),
    };
  }

  public isDynamicModule(
    module: Type<any> | DynamicModule,
  ): module is DynamicModule {
    return module && !!(module as DynamicModule).module;
  }

  /**
   * @param metatype
   * @returns `true` if `metatype` is annotated with the `@Injectable()` decorator.
   */
  private isInjectable(metatype: Type<any>): boolean {
    return !!Reflect.getMetadata(INJECTABLE_WATERMARK, metatype);
  }

  /**
   * @param metatype
   * @returns `true` if `metatype` is annotated with the `@Controller()` decorator.
   */
  private isController(metatype: Type<any>): boolean {
    return !!Reflect.getMetadata(CONTROLLER_WATERMARK, metatype);
  }

  /**
   * @param metatype
   * @returns `true` if `metatype` is annotated with the `@Catch()` decorator.
   */
  private isExceptionFilter(metatype: Type<any>): boolean {
    return !!Reflect.getMetadata(CATCH_WATERMARK, metatype);
  }

  private isForwardReference(
    module: ModuleDefinition,
  ): module is ForwardReference {
    return module && !!(module as ForwardReference).forwardRef;
  }

  /**
   * Resolves a forward reference once per container (see `ModuleCompiler`),
   * so that the module that is scanned and imported is the one that was
   * registered.
   */
  private resolveForwardReference(reference: ForwardReference) {
    return this.container
      .getModuleCompiler()
      .resolveForwardReference(reference);
  }

  private isRequestOrTransient(scope: Scope): boolean {
    return scope === Scope.REQUEST || scope === Scope.TRANSIENT;
  }
}
