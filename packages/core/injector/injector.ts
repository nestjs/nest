import type { ForwardReference, Type } from '@nestjs/common';
import {
  type InjectionToken,
  Logger,
  type LoggerService,
  type OptionalFactoryDependency,
  Scope,
} from '@nestjs/common';
import {
  type Controller,
  type Injectable,
  OPTIONAL_DEPS_METADATA,
  OPTIONAL_PROPERTY_DEPS_METADATA,
  PARAMTYPES_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
  clc,
  isFunction,
  isNil,
  isObject,
  isString,
  isSymbol,
  isUndefined,
} from '@nestjs/common/internal';
import { iterate } from 'iterare';
import { performance } from 'perf_hooks';
import { CircularDependencyException } from '../errors/exceptions/index.js';
import { RuntimeException } from '../errors/exceptions/runtime.exception.js';
import { UndefinedDependencyException } from '../errors/exceptions/undefined-dependency.exception.js';
import { UnknownDependenciesException } from '../errors/exceptions/unknown-dependencies.exception.js';
import {
  DURABLE_REQUEST_WITHOUT_PAYLOAD_MESSAGE,
  MISSING_DECORATOR_METADATA_MESSAGE,
} from '../errors/messages.js';
import { Barrier } from '../helpers/barrier.js';
import { makeSafeInstanceDecorator } from '../helpers/safe-instance-decorator.js';
import { REQUEST } from '../router/request/request-constants.js';
import { STATIC_CONTEXT } from './constants.js';
import { isDebugMode } from './helpers/is-debug-mode.util.js';
import { INQUIRER } from './inquirer/index.js';
import {
  ContextId,
  InstancePerContext,
  InstanceWrapper,
  PropertyMetadata,
} from './instance-wrapper.js';
import { Module } from './module.js';
import { SettlementSignal } from './settlement-signal.js';

/**
 * The type of an injectable dependency
 */
export type InjectorDependency = InjectionToken;

/**
 * The property-based dependency
 */
export interface PropertyDependency {
  key: symbol | string;
  name: InjectorDependency;
  isOptional?: boolean;
  instance?: any;
}

/**
 * Context of a dependency which gets injected by
 * the injector
 */
export interface InjectorDependencyContext {
  /**
   * The name of the property key (property-based injection)
   */
  key?: string | symbol;
  /**
   * The function itself, the name of the function, or injection token.
   */
  name?: Function | string | symbol;
  /**
   * The index of the dependency which gets injected
   * from the dependencies array
   */
  index?: number;
  /**
   * The dependency array which gets injected
   */
  dependencies?: InjectorDependency[];
}

interface ResolutionContext {
  contextId: ContextId;
  inquirer?: InstanceWrapper;
  effectiveInquirerId?: string;
  /**
   * The root inquirer of a transient `inquirer` that has a parent inquirer.
   * It belongs to the resolution, not to the wrapper, as a transient provider
   * is resolved for all of its consumers concurrently.
   */
  rootInquirer?: InstanceWrapper;
  /**
   * The signal of the load of a transient `inquirer` that this resolution
   * belongs to. The wrapper's `settlementSignal` is the one of its latest load,
   * which may belong to another resolution of the same provider.
   */
  inquirerSignal?: SettlementSignal;
  /**
   * The class that asks for the provider, which `INQUIRER` resolves to. Unlike
   * `inquirer`, it is not replaced with the parent inquirer when a transient
   * provider asks for another one.
   */
  consumer?: InstanceWrapper;
}

/**
 * An edge to a dependency, which follows the signal of its load for one
 * context. The signal is read lazily, as the load creates it after the edge.
 */
class HostSettlementRef {
  constructor(
    public readonly id: string,
    private readonly host: InstancePerContext<unknown>,
  ) {}

  get settlementSignal() {
    return this.host.settlementSignal;
  }

  get dependents() {
    return (this.host.dependents ??= []);
  }
}

/**
 * Durable instances that may reference the placeholder of a provider whose
 * deferred load failed, with the error (see `trackDurableDeferredLoad`).
 * These instances live in instance wrappers that every injector of an
 * application shares (the one of the application, the one of each
 * `ModuleRef`, and those of microservices and gateways), so this is shared
 * by all injectors too: an instance one of them knows to be built with a
 * failed placeholder must not be handed out by another.
 */
const failedInstances = new WeakMap<InstancePerContext<unknown>, unknown>();

/**
 * Hosts already reported by `warnOnDurableRequestWithoutPayload`. A host is
 * resolved by whichever injector the caller went through, so this is shared
 * by all of them to warn once per process rather than once per injector.
 */
const durableHostsWithoutPayload = new WeakSet<InstanceWrapper>();

/**
 * Contexts in which a deferred load of a provider of a durable tree failed.
 * Such a context stays failed (see `waitForDeferredLoads`), so it is refused
 * the instances that the failed load marked rather than building them again
 * (see `getInstanceHost`). Like `failedInstances`, it is shared by all
 * injectors, as a context may go through several of them.
 */
const failedContexts = new WeakSet<ContextId>();

export class Injector {
  private logger: LoggerService = new Logger('InjectorLogger');
  private readonly classesWithoutMetadata = new WeakSet<object>();
  private readonly instanceDecorator: (target: unknown) => unknown = (
    target: unknown,
  ) => target;
  /**
   * Per-context loads that the provider which started them could not wait
   * for (see `resolveComponentHost`), awaited by `waitForDeferredLoads`.
   */
  private readonly deferredLoads = new WeakMap<
    ContextId,
    Set<Promise<unknown>>
  >();
  /**
   * Deferred loads that are still running, per durable dependent of the
   * provider being loaded and per context of that dependent (see
   * `trackDurableDeferredLoad`). Like `deferredLoads`, these are kept per
   * injector: a durable provider that resolves another one through its own
   * `ModuleRef` while such a load runs must not wait for it, as the load may
   * be waiting for that provider.
   */
  private readonly durableDeferredLoads = new WeakMap<
    InstanceWrapper,
    WeakMap<ContextId, Set<Promise<unknown>>>
  >();
  private readonly failedInstances = failedInstances;
  private readonly failedContexts = failedContexts;

  constructor(
    private readonly options?: {
      /**
       * Whether to enable preview mode.
       */
      preview: boolean;
      /**
       * Whether to enable deterministic graph snapshot generation.
       */
      snapshot?: boolean;
      /**
       * Function to decorate a freshly created instance.
       */
      instanceDecorator?: (target: unknown) => unknown;
    },
  ) {
    if (options?.instanceDecorator) {
      this.instanceDecorator = makeSafeInstanceDecorator(
        options.instanceDecorator,
      );
    }
  }

  public loadPrototype<T>(
    { token }: InstanceWrapper<T>,
    collection: Map<InjectionToken, InstanceWrapper<T>>,
    contextId = STATIC_CONTEXT,
  ) {
    if (!collection) {
      return;
    }
    const target = collection.get(token)!;
    const instance = target.createPrototype(contextId);
    if (instance) {
      // Update the wrapper in place instead of replacing it with a copy, as
      // hosts (e.g., the classes its enhancers are bound to) keep a reference
      // to it and must be notified of the dependencies it gets later.
      target.setInstanceByContextId(contextId, { instance });
    }
  }

  public async loadInstance<T>(
    wrapper: InstanceWrapper<T>,
    collection: Map<InjectionToken, InstanceWrapper>,
    moduleRef: Module,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
  ) {
    const inquirerId = this.getContextInquirerId(resolutionContext);
    const hostContextId = this.getContextId(
      resolutionContext.contextId,
      wrapper,
    );
    const instanceHost = this.getInstanceHost(
      wrapper,
      hostContextId,
      inquirerId,
      resolutionContext.contextId,
    );

    if (instanceHost.isPending) {
      const settlementSignal = instanceHost.settlementSignal;
      if (
        settlementSignal &&
        this.isCycle(settlementSignal, resolutionContext)
      ) {
        throw new CircularDependencyException(`"${wrapper.name}"`);
      }

      return instanceHost.donePromise!.then((err?: unknown) => {
        if (err) {
          throw err;
        }
        if (this.failedInstances.has(instanceHost)) {
          throw this.failedInstances.get(instanceHost);
        }
        this.linkDurableDeferredLoads(
          wrapper,
          resolutionContext.contextId,
          hostContextId,
        );
      });
    }

    const settlementSignal = this.applySettlementSignal(instanceHost, wrapper);
    const token = wrapper.token || wrapper.name;

    const { inject } = wrapper;
    const targetWrapper = collection.get(token);
    if (isUndefined(targetWrapper)) {
      throw new RuntimeException();
    }
    if (instanceHost.isResolved) {
      return settlementSignal.complete();
    }
    try {
      const t0 = this.getNowTimestamp();
      const localResolutionContext: ResolutionContext = {
        ...this.createResolutionContext(
          resolutionContext.contextId,
          wrapper,
          inquirerId,
        ),
        inquirerSignal: settlementSignal,
        consumer: resolutionContext.consumer ?? resolutionContext.inquirer,
      };
      const callback = async (instances: unknown[], depth = 0) => {
        const properties = await this.resolveProperties(
          wrapper,
          moduleRef,
          inject as InjectionToken[],
          localResolutionContext,
          resolutionContext.inquirer,
        );
        const instance = await this.instantiateClass(
          instances,
          wrapper,
          targetWrapper,
          wrapper.isTransient ? localResolutionContext : resolutionContext,
        );
        this.applyProperties(instance, properties);

        // Count property dependencies too, so their hooks run first
        let propertiesDepth = 0;
        const propertiesMetadata = wrapper.getPropertiesMetadata();
        if (propertiesMetadata?.length) {
          for (const property of propertiesMetadata) {
            if (property.wrapper.hierarchyLevel > propertiesDepth) {
              propertiesDepth = property.wrapper.hierarchyLevel;
            }
          }
        }
        wrapper.hierarchyLevel = Math.max(depth, propertiesDepth) + 1;
        wrapper.initTime = this.getNowTimestamp() - t0;
        settlementSignal.complete();
      };
      await this.resolveConstructorParams<T>(
        wrapper,
        moduleRef,
        inject as InjectionToken[],
        callback,
        localResolutionContext,
        resolutionContext.inquirer,
      );
      if (!instanceHost.isResolved) {
        if (resolutionContext.contextId === STATIC_CONTEXT) {
          await this.lookupSkippedProperties(wrapper, moduleRef);
        }
        settlementSignal.complete();
      }
    } catch (err) {
      wrapper.removeInstanceByContextId(
        this.getContextId(resolutionContext.contextId, wrapper),
        inquirerId,
      );

      settlementSignal.error(err);
      throw err;
    }
  }

  public async loadMiddleware(
    wrapper: InstanceWrapper,
    collection: Map<InjectionToken, InstanceWrapper>,
    moduleRef: Module,
    contextId = STATIC_CONTEXT,
    inquirer?: InstanceWrapper,
  ) {
    const { metatype, token } = wrapper;
    const targetWrapper = collection.get(token)!;
    if (!isUndefined(targetWrapper.instance)) {
      return;
    }
    targetWrapper.instance = Object.create(metatype!.prototype);
    await this.loadInstance(
      wrapper,
      collection,
      moduleRef,
      this.createResolutionContext(contextId, inquirer || wrapper),
    );
  }

  public async loadController(
    wrapper: InstanceWrapper<Controller>,
    moduleRef: Module,
    contextId = STATIC_CONTEXT,
  ) {
    const controllers = moduleRef.controllers;
    await this.loadInstance<Controller>(
      wrapper,
      controllers,
      moduleRef,
      this.createResolutionContext(contextId, wrapper),
    );
    if (wrapper.isDependencyTreeStatic()) {
      // A static controller never gets a per-request load, so its transient
      // enhancers must exist for the controller before the first request.
      return this.loadEnhancers(
        contextId,
        wrapper,
        wrapper.getEnhancersMetadata() || [],
      );
    }
    await this.loadEnhancersPerContext(wrapper, contextId, wrapper);
  }

  public async loadInjectable<T = any>(
    wrapper: InstanceWrapper<T>,
    moduleRef: Module,
    contextId = STATIC_CONTEXT,
    inquirer?: InstanceWrapper,
  ) {
    const injectables = moduleRef.injectables;
    await this.loadInstance<T>(
      wrapper,
      injectables,
      moduleRef,
      this.createResolutionContext(contextId, inquirer),
    );
  }

  public async loadProvider(
    wrapper: InstanceWrapper<Injectable>,
    moduleRef: Module,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
  ) {
    if (this.shouldSkipProviderLoading(wrapper, resolutionContext)) {
      if (!resolutionContext.inquirer) {
        await this.lookupSkippedProviderDependencies(wrapper, moduleRef);
      }
      return;
    }
    const providers = moduleRef.providers;
    await this.loadInstance<Injectable>(
      wrapper,
      providers,
      moduleRef,
      resolutionContext,
    );
    if (
      resolutionContext.contextId === STATIC_CONTEXT &&
      !resolutionContext.inquirer &&
      wrapper.isDependencyTreeStatic()
    ) {
      // A static provider that hosts handlers (e.g., an entry provider or a
      // gateway) never gets a per-request load either, so its transient
      // enhancers must exist for the provider before the first call.
      // Only its bootstrap load (no inquirer) waits for them, as they may depend
      // on a provider that is itself waiting for this one. The non-transient
      // ones are shared, and get loaded with the injectables of the module.
      const enhancers = wrapper.getEnhancersMetadata() || [];
      return this.loadEnhancers(
        STATIC_CONTEXT,
        wrapper,
        enhancers.filter(item => item.isTransient),
      );
    }
    await this.loadEnhancersPerContext(
      wrapper,
      resolutionContext.contextId,
      wrapper,
    );
  }

  public applySettlementSignal<T>(
    instancePerContext: InstancePerContext<T>,
    host: InstanceWrapper<T>,
  ) {
    const settlementSignal = new SettlementSignal(
      (instancePerContext.dependents ??= []),
    );
    instancePerContext.donePromise = settlementSignal.asPromise();
    instancePerContext.isPending = true;
    instancePerContext.settlementSignal = settlementSignal;
    host.settlementSignal = settlementSignal;

    return settlementSignal;
  }

  public async resolveConstructorParams<T>(
    wrapper: InstanceWrapper<T>,
    moduleRef: Module,
    inject: InjectorDependency[] | undefined,
    callback: (args: unknown[], depth?: number) => void | Promise<void>,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    parentInquirer?: InstanceWrapper,
  ) {
    const metadata = wrapper.getCtorMetadata();

    if (
      resolutionContext.contextId !== STATIC_CONTEXT &&
      this.hasDenseCtorMetadata(wrapper, inject, metadata)
    ) {
      const deps = await this.loadCtorMetadata(
        metadata,
        resolutionContext.contextId,
        resolutionContext.inquirer,
        parentInquirer,
        resolutionContext.effectiveInquirerId,
        resolutionContext.inquirerSignal,
        resolutionContext.consumer,
      );
      return callback(deps);
    }

    const isFactoryProvider = !isNil(inject);
    const [dependencies, optionalDependenciesIds] = isFactoryProvider
      ? this.getFactoryProviderDependencies(wrapper)
      : this.getClassDependencies(wrapper);

    if (!dependencies.length) {
      // Preserve the microtask yield of Promise.all([]) for forwardRef/hook ordering.
      await undefined;
      this.releaseDetachedWrappers(wrapper, parentInquirer);
      await callback([], 0);
      return;
    }

    const paramBarrier = new Barrier(dependencies.length);
    let isResolved = true;
    let depth = 0;
    const resolveParam = async (param: unknown, index: number) => {
      let isFound = false;
      try {
        if (this.isInquirer(param, parentInquirer)) {
          /*
           * Signal the barrier to make sure other dependencies do not get stuck waiting forever.
           */
          paramBarrier.signal();

          return resolutionContext.consumer?.instance;
        }
        if (resolutionContext.inquirer?.isTransient && parentInquirer) {
          // When `inquirer` is transient too, inherit the parent inquirer
          // This is required to ensure that transient providers are only resolved
          // when requested
          resolutionContext.rootInquirer = parentInquirer;
        }
        const nestedResolutionContext =
          this.getStaticTransientResolutionContext(
            resolutionContext,
            parentInquirer,
          );
        const paramWrapper = await this.resolveSingleParam<T>(
          wrapper,
          param as Type | string | symbol,
          { index, dependencies },
          moduleRef,
          nestedResolutionContext,
          index,
        );
        isFound = true;

        /*
         * Ensure that all instance wrappers are resolved at this point before we continue.
         * Otherwise the staticity of `wrapper`'s dependency tree may be evaluated incorrectly
         * and result in undefined / null injection.
         */
        await paramBarrier.signalAndWait();

        const effectiveResolutionContext = this.getEffectiveResolutionContext(
          paramWrapper,
          resolutionContext,
          parentInquirer,
        );
        const paramWrapperWithInstance = await this.resolveComponentHost(
          moduleRef,
          paramWrapper,
          effectiveResolutionContext,
        );

        if (paramWrapperWithInstance.hierarchyLevel > depth) {
          depth = paramWrapperWithInstance.hierarchyLevel;
        }

        const instanceHost = paramWrapperWithInstance.getInstanceByContextId(
          this.getContextId(
            effectiveResolutionContext.contextId,
            paramWrapperWithInstance,
          ),
          effectiveResolutionContext.effectiveInquirerId,
        );
        if (!instanceHost.isResolved && !paramWrapperWithInstance.forwardRef) {
          isResolved = false;
        }
        if (
          this.shouldInjectDurablePayload(
            paramWrapperWithInstance,
            wrapper,
            parentInquirer,
            resolutionContext.contextId,
          )
        ) {
          return resolutionContext.contextId.payload;
        }
        return instanceHost?.instance;
      } catch (err) {
        /*
         * Signal the barrier to make sure other dependencies do not get stuck waiting forever. We
         * do not care if this occurs after `Barrier.signalAndWait()` is called in the `try` block
         * because the barrier will always have been resolved by then.
         */
        paramBarrier.signal();

        const isOptional = optionalDependenciesIds.includes(index);
        if (
          !isOptional ||
          this.isLoadOfFoundDependency(isFound, resolutionContext)
        ) {
          throw err;
        }
        return undefined;
      }
    };
    const loads = dependencies.map(resolveParam);
    let instances: unknown[];
    try {
      instances = await Promise.all(loads);
    } catch (err) {
      this.releaseDetachedWrappersOnSettle(loads, wrapper, parentInquirer);
      throw err;
    }
    this.releaseDetachedWrappers(wrapper, parentInquirer);
    isResolved && (await callback(instances, depth));
  }

  public getClassDependencies<T>(
    wrapper: InstanceWrapper<T>,
  ): [InjectorDependency[], number[]] {
    const ctorRef = wrapper.metatype as Type<any>;
    const dependencies = this.reflectConstructorParams(ctorRef);
    const optionalDependenciesIds = this.reflectOptionalParams(ctorRef);
    this.warnOnMissingDecoratorMetadata(
      ctorRef,
      dependencies,
      optionalDependenciesIds,
    );

    return [dependencies, optionalDependenciesIds];
  }

  /**
   * A decorated class that takes constructor parameters has parameter types
   * only if its compiler emits decorator metadata, and tsx and esbuild don't.
   * Without them, a dependency nothing names is `undefined` until the first
   * request that uses it, so this says so while the application starts. It
   * doesn't throw, as a class may tolerate that. An undecorated class has no
   * metadata either way, so it isn't checked. Only a class's own parameter
   * types describe the constructor it declares: those it inherits, say from
   * a library built with tsc, leave the parameters it adds undefined.
   */
  private warnOnMissingDecoratorMetadata(
    type: Type<unknown>,
    dependencies: InjectorDependency[],
    optionalDependenciesIds: number[],
  ) {
    if (
      type.length === 0 ||
      this.classesWithoutMetadata.has(type) ||
      Reflect.hasOwnMetadata(PARAMTYPES_METADATA, type) ||
      Reflect.getOwnMetadataKeys(type).length === 0
    ) {
      return;
    }
    for (let index = 0; index < type.length; index++) {
      if (
        dependencies[index] === undefined &&
        !optionalDependenciesIds.includes(index)
      ) {
        this.classesWithoutMetadata.add(type);
        this.logger.warn(MISSING_DECORATOR_METADATA_MESSAGE(type.name, index));
        return;
      }
    }
  }

  public getFactoryProviderDependencies<T>(
    wrapper: InstanceWrapper<T>,
  ): [InjectorDependency[], number[]] {
    const optionalDependenciesIds: number[] = [];
    const inject = wrapper.inject;
    if (!inject) {
      return [[], optionalDependenciesIds];
    }

    /**
     * Same as the internal utility function `isOptionalFactoryDependency` from `@nestjs/common`.
     * We are duplicating it here because that one is not supposed to be exported.
     */
    function isOptionalFactoryDependency(
      value: InjectionToken | OptionalFactoryDependency,
    ): value is OptionalFactoryDependency {
      const token = (value as OptionalFactoryDependency)?.token;
      if (isNil(token)) {
        return false;
      }
      return (
        !isUndefined((value as OptionalFactoryDependency).optional) &&
        !(value as any).prototype
      );
    }

    const mapFactoryProviderInjectArray = (
      item: InjectionToken | OptionalFactoryDependency,
      index: number,
    ): InjectionToken => {
      const isWrappedDependency =
        !isNil(item) && typeof item === 'object' && 'token' in item;
      const token = isWrappedDependency
        ? (item as OptionalFactoryDependency).token
        : item;

      if (isNil(token)) {
        throw new UndefinedDependencyException(wrapper.name, {
          index,
          dependencies: (wrapper.inject ?? undefined) as
            InjectorDependency[] | undefined,
        });
      }
      if (typeof item !== 'object') {
        return item;
      }
      if (isOptionalFactoryDependency(item)) {
        if (item.optional) {
          optionalDependenciesIds.push(index);
        }
        return item?.token;
      }
      return item;
    };
    const dependencies = Array.from(inject, mapFactoryProviderInjectArray);
    return [dependencies, optionalDependenciesIds];
  }

  public reflectConstructorParams(type: Type<unknown> | Function): any[] {
    const paramtypes = [
      ...(Reflect.getMetadata(PARAMTYPES_METADATA, type) || []),
    ];
    const selfParams = this.reflectSelfParams(type);

    selfParams.forEach(({ index, param }) => (paramtypes[index] = param));
    return Array.from(paramtypes);
  }

  public reflectOptionalParams(type: Type<unknown> | Function): any[] {
    const ctorOwner = this.getConstructorOwner(type);
    return Reflect.getOwnMetadata(OPTIONAL_DEPS_METADATA, ctorOwner) || [];
  }

  /**
   * Returns the class in the prototype chain that declares the constructor
   * `type` is instantiated with. A subclass without its own constructor
   * inherits both the parent's parameter types and its `@Optional()` flags,
   * while a subclass that redeclares the constructor must not inherit the
   * parent's flags, as its parameters are unrelated to the parent's.
   */
  private getConstructorOwner(
    type: Type<unknown> | Function,
  ): Type<unknown> | Function {
    let current: Type<unknown> | Function | null = type;
    while (isFunction(current) && current !== Function.prototype) {
      if (
        Reflect.hasOwnMetadata(PARAMTYPES_METADATA, current) ||
        Reflect.hasOwnMetadata(OPTIONAL_DEPS_METADATA, current) ||
        Reflect.hasOwnMetadata(SELF_DECLARED_DEPS_METADATA, current)
      ) {
        return current;
      }
      current = Object.getPrototypeOf(current);
    }
    return type;
  }

  public reflectSelfParams(type: Type<unknown> | Function): any[] {
    return Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, type) || [];
  }

  public async resolveSingleParam<T>(
    wrapper: InstanceWrapper<T>,
    param: Type<any> | string | symbol,
    dependencyContext: InjectorDependencyContext,
    moduleRef: Module,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    keyOrIndex?: symbol | string | number,
  ) {
    if (isUndefined(param)) {
      this.logger.log(
        'Nest encountered an undefined dependency. This may be due to a circular import or a missing dependency declaration.',
      );
      throw new UndefinedDependencyException(
        wrapper.name,
        dependencyContext,
        moduleRef,
      );
    }
    const token = this.resolveParamToken(wrapper, param);
    return this.resolveComponentWrapper(
      moduleRef,
      token,
      dependencyContext,
      wrapper,
      resolutionContext,
      keyOrIndex,
    );
  }

  public resolveParamToken<T>(
    wrapper: InstanceWrapper<T>,
    param: Type<any> | string | symbol | ForwardReference,
  ) {
    if (typeof param === 'object' && 'forwardRef' in param) {
      wrapper.forwardRef = true;
      return param.forwardRef();
    }
    return param;
  }

  public async resolveComponentWrapper<T>(
    moduleRef: Module,
    token: InjectionToken,
    dependencyContext: InjectorDependencyContext,
    wrapper: InstanceWrapper<T>,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    keyOrIndex?: symbol | string | number,
  ): Promise<InstanceWrapper> {
    this.printResolvingDependenciesLog(token, resolutionContext.inquirer);
    this.printLookingForProviderLog(token, moduleRef);
    const providers = moduleRef.providers;
    return this.lookupComponent(
      providers,
      moduleRef,
      { ...dependencyContext, name: token },
      wrapper,
      resolutionContext,
      keyOrIndex,
    );
  }

  public async resolveComponentHost<T>(
    moduleRef: Module,
    instanceWrapper: InstanceWrapper<T | Promise<T>>,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
  ): Promise<InstanceWrapper> {
    const inquirerId = this.getContextInquirerId(resolutionContext);
    const instanceHost = this.getInstanceHost(
      instanceWrapper,
      this.getContextId(resolutionContext.contextId, instanceWrapper),
      inquirerId,
      resolutionContext.contextId,
    );
    if (
      !instanceHost.isResolved &&
      (!instanceWrapper.forwardRef ||
        this.isFactoryToAwait(instanceWrapper, instanceHost, resolutionContext))
    ) {
      this.insertSettlementRef(
        resolutionContext,
        instanceWrapper,
        instanceHost,
      );

      await this.loadProvider(
        instanceWrapper,
        instanceWrapper.host ?? moduleRef,
        resolutionContext,
      );
    } else if (
      !instanceHost.isResolved &&
      instanceWrapper.forwardRef &&
      (resolutionContext.contextId !== STATIC_CONTEXT || !!inquirerId)
    ) {
      /**
       * When circular dependency has been detected between
       * either request/transient providers, we have to asynchronously
       * resolve instance host for a specific contextId or inquirer, to ensure
       * that eventual lazily created instance will be merged with the prototype
       * instantiated beforehand.
       */
      if (instanceHost.donePromise) {
        const deferredLoad = instanceHost.donePromise.then((err?: unknown) => {
          // The placeholder handed out belongs to the load that failed...
          if (err) {
            throw err;
          }
          // ...or to an instance built with a provider whose deferred load
          // failed (see `trackDurableDeferredLoad`). Loading the provider
          // would build it again (see `getInstanceHost`), which may defer
          // this load again and fail the same way, without end
          if (this.failedInstances.has(instanceHost)) {
            throw this.failedInstances.get(instanceHost);
          }
          return this.loadProvider(
            instanceWrapper,
            instanceWrapper.host ?? moduleRef,
            resolutionContext,
          );
        });
        void deferredLoad.catch(err => {
          instanceHost.settlementSignal?.error(err);
        });
        this.addDeferredLoad(resolutionContext.contextId, deferredLoad);
        this.trackDurableDeferredLoad(
          instanceWrapper,
          resolutionContext.contextId,
          deferredLoad,
        );
      } else {
        /**
         * No load has ever been scheduled for this context (e.g., request-scoped
         * providers are no longer instantiated during static bootstrap, so a fresh
         * durable/request sub-tree host has no inherited `donePromise`).
         * Record the edge before loading it, so that if this load reaches the
         * inquirer while it is still pending, `isCycle()` sees the cycle and throws
         * instead of awaiting a `donePromise` that depends on itself.
         */
        this.insertSettlementRef(
          resolutionContext,
          instanceWrapper,
          instanceHost,
        );

        await this.loadProvider(
          instanceWrapper,
          instanceWrapper.host ?? moduleRef,
          resolutionContext,
        );
      }
    }
    if (instanceWrapper.async) {
      const host = instanceWrapper.getInstanceByContextId(
        this.getContextId(resolutionContext.contextId, instanceWrapper),
        inquirerId,
      );
      host.instance = await host.instance;
      instanceWrapper.setInstanceByContextId(
        resolutionContext.contextId,
        host,
        inquirerId,
      );
    }
    this.linkDurableDeferredLoads(
      instanceWrapper,
      resolutionContext.contextId,
      this.getContextId(resolutionContext.contextId, instanceWrapper),
    );
    return instanceWrapper;
  }

  public async lookupComponent<T = any>(
    providers: Map<Function | string | symbol, InstanceWrapper>,
    moduleRef: Module,
    dependencyContext: InjectorDependencyContext,
    wrapper: InstanceWrapper<T>,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    keyOrIndex?: symbol | string | number,
  ): Promise<InstanceWrapper<T>> {
    const token = wrapper.token || wrapper.name;
    const { name } = dependencyContext;
    if (wrapper && token === name) {
      throw new UnknownDependenciesException(
        wrapper.name,
        dependencyContext,
        moduleRef,
        { id: wrapper.id },
      );
    }
    if (name && providers.has(name)) {
      const instanceWrapper = this.getDependencyWrapper(
        providers.get(name)!,
        wrapper,
      );
      this.printFoundInModuleLog(name, moduleRef);
      this.addDependencyMetadata(keyOrIndex!, wrapper, instanceWrapper);
      return instanceWrapper;
    }
    return this.lookupComponentInParentModules(
      dependencyContext,
      moduleRef,
      wrapper,
      resolutionContext,
      keyOrIndex,
    );
  }

  public async lookupComponentInParentModules<T = any>(
    dependencyContext: InjectorDependencyContext,
    moduleRef: Module,
    wrapper: InstanceWrapper<T>,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    keyOrIndex?: symbol | string | number,
  ) {
    const instanceWrapper = await this.lookupComponentInImports(
      moduleRef,
      dependencyContext.name!,
      wrapper,
      new Set<string>(),
      resolutionContext,
      keyOrIndex,
    );
    if (isNil(instanceWrapper)) {
      throw new UnknownDependenciesException(
        wrapper.name,
        dependencyContext,
        moduleRef,
        { id: wrapper.id },
      );
    }
    return instanceWrapper;
  }

  public async lookupComponentInImports(
    moduleRef: Module,
    name: InjectionToken,
    wrapper: InstanceWrapper,
    moduleRegistry: Set<string> = new Set<string>(),
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    keyOrIndex?: symbol | string | number,
    isTraversing?: boolean,
  ): Promise<any> {
    return this.lookupComponentInImportsSync(
      moduleRef,
      name,
      wrapper,
      moduleRegistry,
      resolutionContext,
      keyOrIndex,
      isTraversing,
    );
  }

  /**
   * Recursive part of `lookupComponentInImports`. Kept synchronous so a lookup
   * walks the import graph in one go instead of yielding to other in-flight
   * resolutions at every import level.
   */
  private lookupComponentInImportsSync(
    moduleRef: Module,
    name: InjectionToken,
    wrapper: InstanceWrapper,
    moduleRegistry: Set<string>,
    resolutionContext: ResolutionContext,
    keyOrIndex?: symbol | string | number,
    isTraversing?: boolean,
  ): InstanceWrapper | null {
    let instanceWrapperRef: InstanceWrapper | null = null;
    const imports = moduleRef.imports || new Set<Module>();

    for (const relatedModule of imports) {
      if (!relatedModule) {
        continue;
      }
      if (isTraversing && !moduleRef.exports.has(relatedModule.metatype)) {
        continue;
      }
      if (moduleRegistry.has(relatedModule.id)) {
        continue;
      }
      this.printLookingForProviderLog(name, relatedModule);
      moduleRegistry.add(relatedModule.id);

      const { providers, exports } = relatedModule;
      if (!exports.has(name) || !providers.has(name)) {
        const instanceRef = this.lookupComponentInImportsSync(
          relatedModule,
          name,
          wrapper,
          moduleRegistry,
          resolutionContext,
          keyOrIndex,
          true,
        );
        if (instanceRef) {
          this.addDependencyMetadata(keyOrIndex!, wrapper, instanceRef);
          return instanceRef;
        }
        continue;
      }
      this.printFoundInModuleLog(name, relatedModule);
      instanceWrapperRef = this.getDependencyWrapper(
        providers.get(name)!,
        wrapper,
      );
      this.addDependencyMetadata(keyOrIndex!, wrapper, instanceWrapperRef);

      /*
       * Stop at the first direct export match. Continuing when the provider is
       * already resolved would let a later import (e.g. a global forRoot module)
       * override an explicit forFeature import for the same token.
       */
      break;
    }
    return instanceWrapperRef;
  }

  /**
   * Returns the provider that an alias (`useExisting`) stands for, following
   * a chain of aliases, each looked up the way the alias looks it up when it
   * is loaded. An alias is a default-scoped provider of its own, so injecting
   * it would hand the one instance it got itself to every consumer, which
   * breaks a transient provider behind it. Returns the alias as it is when
   * the provider it stands for is not found, or when the aliases point to
   * each other, so that loading the alias reports it.
   *
   * Synchronous, so that a lookup settles after as many microtask hops
   * whether it finds an alias or not.
   */
  public getAliasedWrapper(alias: InstanceWrapper): InstanceWrapper {
    const aliases = new Set<InstanceWrapper>();
    let instanceWrapper = alias;
    while (instanceWrapper.isAlias && instanceWrapper.host) {
      if (aliases.has(instanceWrapper)) {
        return alias;
      }
      aliases.add(instanceWrapper);

      // `{ inject: [useExisting] }` (see `Module#addCustomUseExisting`)
      const dependency = instanceWrapper.inject?.[0];
      const token =
        isObject(dependency) && 'forwardRef' in dependency
          ? (dependency as ForwardReference).forwardRef()
          : dependency;
      if (isNil(token)) {
        return alias;
      }
      const { host } = instanceWrapper;
      const aliasedWrapper =
        host.providers.get(token) ??
        this.lookupComponentInImportsSync(
          host,
          token,
          instanceWrapper,
          new Set<string>(),
          { contextId: STATIC_CONTEXT },
          0,
        );
      if (!aliasedWrapper) {
        return alias;
      }
      instanceWrapper = aliasedWrapper;
    }
    return instanceWrapper;
  }

  /**
   * The wrapper to inject for the one found for a dependency of the given
   * wrapper: the provider an alias stands for (see `getAliasedWrapper`),
   * except to another alias, which loads it itself.
   */
  private getDependencyWrapper(
    instanceWrapper: InstanceWrapper,
    wrapper: InstanceWrapper,
  ): InstanceWrapper {
    return instanceWrapper.isAlias && !wrapper.isAlias
      ? this.getAliasedWrapper(instanceWrapper)
      : instanceWrapper;
  }

  public async resolveProperties<T>(
    wrapper: InstanceWrapper<T>,
    moduleRef: Module,
    inject?: InjectorDependency[],
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
    parentInquirer?: InstanceWrapper,
  ): Promise<PropertyDependency[]> {
    if (!isNil(inject)) {
      return [];
    }
    const metadata = wrapper.getPropertiesMetadata();
    if (
      resolutionContext.contextId !== STATIC_CONTEXT &&
      this.hasCompletePropertiesMetadata(wrapper, metadata)
    ) {
      return this.loadPropertiesMetadata(
        metadata,
        resolutionContext.contextId,
        resolutionContext.inquirer,
        parentInquirer,
        resolutionContext.effectiveInquirerId,
        resolutionContext.inquirerSignal,
        resolutionContext.consumer,
      );
    }
    const properties = this.reflectProperties(wrapper.metatype as Type<any>);
    if (!properties.length) {
      // Preserve the microtask yield of Promise.all([]) for lifecycle hierarchy ordering.
      await undefined;
      this.releaseDetachedWrappers(wrapper, parentInquirer);
      return [];
    }
    const propertyBarrier = new Barrier(properties.length);
    const loads = properties.map(async (item: PropertyDependency) => {
      let isFound = false;
      try {
        const dependencyContext = {
          key: item.key,
          name: item.name as Function | string | symbol,
        };
        if (this.isInquirer(item.name, parentInquirer)) {
          /*
           * Signal the barrier to make sure other dependencies do not get stuck waiting forever.
           */
          propertyBarrier.signal();

          return resolutionContext.consumer?.instance;
        }
        const nestedResolutionContext =
          this.getStaticTransientResolutionContext(
            resolutionContext,
            parentInquirer,
          );
        const paramWrapper = await this.resolveSingleParam<T>(
          wrapper,
          item.name as string,
          dependencyContext,
          moduleRef,
          nestedResolutionContext,
          item.key,
        );
        isFound = true;

        /*
         * Ensure that all instance wrappers are resolved at this point before we continue.
         * Otherwise the staticity of `wrapper`'s dependency tree may be evaluated incorrectly
         * and result in undefined / null injection.
         */
        await propertyBarrier.signalAndWait();

        const effectivePropertyResolutionContext =
          this.getEffectiveResolutionContext(
            paramWrapper,
            resolutionContext,
            parentInquirer,
          );
        const paramWrapperWithInstance = await this.resolveComponentHost(
          moduleRef,
          paramWrapper,
          effectivePropertyResolutionContext,
        );
        if (!paramWrapperWithInstance) {
          return undefined;
        }
        const instanceHost = paramWrapperWithInstance.getInstanceByContextId(
          this.getContextId(
            effectivePropertyResolutionContext.contextId,
            paramWrapperWithInstance,
          ),
          effectivePropertyResolutionContext.effectiveInquirerId,
        );
        if (
          this.shouldInjectDurablePayload(
            paramWrapperWithInstance,
            wrapper,
            parentInquirer,
            resolutionContext.contextId,
          )
        ) {
          return resolutionContext.contextId.payload;
        }
        return instanceHost.instance;
      } catch (err) {
        /*
         * Signal the barrier to make sure other dependencies do not get stuck waiting forever. We
         * do not care if this occurs after `Barrier.signalAndWait()` is called in the `try` block
         * because the barrier will always have been resolved by then.
         */
        propertyBarrier.signal();

        if (
          !item.isOptional ||
          this.isLoadOfFoundDependency(isFound, resolutionContext)
        ) {
          throw err;
        }
        return undefined;
      }
    });
    let instances: unknown[];
    try {
      instances = await Promise.all(loads);
    } catch (err) {
      this.releaseDetachedWrappersOnSettle(loads, wrapper, parentInquirer);
      throw err;
    }
    this.releaseDetachedWrappers(wrapper, parentInquirer);
    return properties.map((item: PropertyDependency, index: number) => ({
      ...item,
      instance: instances[index],
    }));
  }

  public reflectProperties<T>(type: Type<T>): PropertyDependency[] {
    const properties = Reflect.getMetadata(PROPERTY_DEPS_METADATA, type);
    if (!properties || (Array.isArray(properties) && properties.length === 0)) {
      return [];
    }
    const optionalKeys: string[] =
      Reflect.getMetadata(OPTIONAL_PROPERTY_DEPS_METADATA, type) || [];

    return properties.map((item: any) => ({
      ...item,
      name: item.type,
      isOptional: optionalKeys.includes(item.key),
    }));
  }

  public applyProperties<T = any>(
    instance: T,
    properties: PropertyDependency[],
  ): void {
    if (!properties?.length || !isObject(instance)) {
      return;
    }
    for (let i = 0; i < properties.length; i++) {
      const item = properties[i];
      if (!isNil(item.instance)) {
        instance[item.key] = item.instance;
      }
    }
  }

  public async instantiateClass<T = any>(
    instances: any[],
    wrapper: InstanceWrapper,
    targetMetatype: InstanceWrapper,
    resolutionContext: ResolutionContext = { contextId: STATIC_CONTEXT },
  ): Promise<T> {
    const { metatype, inject } = wrapper;
    const inquirerId = this.getContextInquirerId(resolutionContext);
    const instanceHost = targetMetatype.getInstanceByContextId(
      this.getContextId(resolutionContext.contextId, targetMetatype),
      inquirerId,
    );
    const isInContext = this.isInContext(wrapper, resolutionContext);

    if (this.options?.preview && !wrapper.host?.initOnPreview) {
      instanceHost.isResolved = true;
      return instanceHost.instance;
    }

    if (isNil(inject) && isInContext) {
      instanceHost.instance = wrapper.forwardRef
        ? Object.assign(
            instanceHost.instance,
            new (metatype as Type<any>)(...instances),
          )
        : new (metatype as Type<any>)(...instances);

      instanceHost.instance = this.instanceDecorator(instanceHost.instance);
      instanceHost.isConstructorCalled = true;
    } else if (isInContext) {
      const factoryReturnValue = (targetMetatype.metatype as any as Function)(
        ...instances,
      );
      instanceHost.instance = await factoryReturnValue;
      instanceHost.instance = this.instanceDecorator(instanceHost.instance);
      instanceHost.isConstructorCalled = true;
    }
    instanceHost.isResolved = true;
    return instanceHost.instance;
  }

  public async loadPerContext<T = any>(
    instance: T,
    moduleRef: Module,
    collection: Map<InjectionToken, InstanceWrapper>,
    ctx: ContextId,
    wrapper?: InstanceWrapper,
  ): Promise<T> {
    if (!wrapper) {
      const injectionToken = (instance as any).constructor!;
      const holdsInstance = (item: InstanceWrapper) =>
        !item.isAlias && item.instance === instance;
      const classWrapper = collection.get(injectionToken);
      wrapper =
        classWrapper && holdsInstance(classWrapper)
          ? classWrapper
          : // A class provider registered under a token other than its class
            // (which may be registered under its class as well)
            (iterate(collection.values()).find(holdsInstance) ?? classWrapper);
    } else {
      wrapper = collection.get(wrapper.token) ?? wrapper;
    }
    await this.loadInstance(
      wrapper!,
      collection,
      moduleRef,
      this.createResolutionContext(ctx, wrapper),
    );
    await this.loadEnhancersPerContext(wrapper!, ctx, wrapper);
    await this.waitForDeferredLoads(ctx);

    const host = wrapper!.getInstanceByContextId(
      this.getContextId(ctx, wrapper!),
      wrapper!.id,
    );
    return host && (host.instance as T);
  }

  /**
   * Waits for the loads deferred while resolving the given context (see
   * `resolveComponentHost`), including those that the durable instances it
   * uses were built with (see `trackDurableDeferredLoad`), and throws if one
   * of them failed. A failed load is kept, as instances of the context already
   * reference the provider that it failed to instantiate.
   */
  public async waitForDeferredLoads(contextId: ContextId) {
    const deferredLoads = this.deferredLoads.get(contextId);
    if (!deferredLoads) {
      return;
    }
    for (const deferredLoad of deferredLoads) {
      await deferredLoad;
      deferredLoads.delete(deferredLoad);
    }
  }

  public async loadEnhancersPerContext(
    wrapper: InstanceWrapper,
    ctx: ContextId,
    inquirer?: InstanceWrapper,
    enhancers?: InstanceWrapper[],
  ) {
    if (ctx === STATIC_CONTEXT) {
      return;
    }
    await this.loadEnhancers(
      ctx,
      inquirer,
      enhancers ?? wrapper.getEnhancersMetadata(),
    );
  }

  private async loadEnhancers(
    ctx: ContextId,
    inquirer: InstanceWrapper | undefined,
    enhancers?: InstanceWrapper[],
  ) {
    if (!enhancers?.length) {
      // Preserve the microtask yield of Promise.all([]) for concurrent resolution ordering.
      await undefined;
      return;
    }
    const loadEnhancer = (item: InstanceWrapper) => {
      const hostModule = item.host!;
      return this.loadInstance(
        item,
        hostModule.injectables,
        hostModule,
        this.createResolutionContext(ctx, inquirer),
      );
    };
    await Promise.all(enhancers.map(loadEnhancer));
  }

  public async loadCtorMetadata(
    metadata: InstanceWrapper<any>[],
    contextId: ContextId,
    inquirer?: InstanceWrapper,
    parentInquirer?: InstanceWrapper,
    inquirerId?: string,
    inquirerSignal?: SettlementSignal,
    consumer?: InstanceWrapper,
  ): Promise<any[]> {
    const loads = metadata.map(async item =>
      this.resolveScopedComponentHost(
        item,
        contextId,
        inquirer,
        parentInquirer,
        inquirerId,
        inquirerSignal,
        consumer,
      ),
    );
    let hosts: Array<InstanceWrapper<any> | undefined>;
    try {
      hosts = await Promise.all(loads);
    } catch (err) {
      this.releaseDetachedWrappersOnSettle(loads, inquirer, parentInquirer);
      throw err;
    }
    this.releaseDetachedWrappers(inquirer, parentInquirer);
    const resolutionContext = this.createResolutionContext(
      contextId,
      inquirer,
      inquirerId,
    );
    return hosts.map((item, index) => {
      const dependency = metadata[index];
      const effectiveInquirerId = this.getEffectiveInquirerId(
        dependency,
        resolutionContext,
        parentInquirer,
      );

      if (
        this.shouldInjectDurablePayload(
          item,
          inquirer,
          parentInquirer,
          contextId,
        )
      ) {
        return contextId.payload;
      }
      return item?.getInstanceByContextId(
        this.getContextId(contextId, item),
        effectiveInquirerId,
      ).instance;
    });
  }

  public async loadPropertiesMetadata(
    metadata: PropertyMetadata[],
    contextId: ContextId,
    inquirer?: InstanceWrapper,
    parentInquirer?: InstanceWrapper,
    inquirerId?: string,
    inquirerSignal?: SettlementSignal,
    consumer?: InstanceWrapper,
  ): Promise<PropertyDependency[]> {
    const loads = metadata.map(async ({ wrapper: item, key }) => ({
      key,
      host: await this.resolveScopedComponentHost(
        item,
        contextId,
        inquirer,
        parentInquirer,
        inquirerId,
        inquirerSignal,
        consumer,
      ),
    }));
    let dependenciesHosts: Array<{
      key: string | symbol;
      host: InstanceWrapper | undefined;
    }>;
    try {
      dependenciesHosts = await Promise.all(loads);
    } catch (err) {
      this.releaseDetachedWrappersOnSettle(loads, inquirer, parentInquirer);
      throw err;
    }
    this.releaseDetachedWrappers(inquirer, parentInquirer);
    const resolutionContext = this.createResolutionContext(
      contextId,
      inquirer,
      inquirerId,
    );
    return dependenciesHosts.map(({ key, host }, index) => {
      const effectiveInquirerId = this.getEffectiveInquirerId(
        metadata[index].wrapper,
        resolutionContext,
        parentInquirer,
      );

      return {
        key,
        name: key,
        instance: this.shouldInjectDurablePayload(
          host,
          inquirer,
          parentInquirer,
          contextId,
        )
          ? contextId.payload
          : host?.getInstanceByContextId(
              this.getContextId(contextId, host),
              effectiveInquirerId,
            ).instance,
      };
    });
  }

  private addDeferredLoad(
    contextId: ContextId,
    deferredLoad: Promise<unknown>,
  ) {
    if (contextId === STATIC_CONTEXT) {
      return;
    }
    let deferredLoads = this.deferredLoads.get(contextId);
    if (!deferredLoads) {
      deferredLoads = new Set();
      this.deferredLoads.set(contextId, deferredLoads);
    }
    deferredLoads.add(deferredLoad);
  }

  /**
   * In a durable context (see `ContextIdStrategy`), the dependents built with
   * the placeholder of a provider whose load is deferred are shared with the
   * next contexts mapped to it, which do not wait for that load. Until it
   * settles, the contexts that use them wait for it as well (see
   * `linkDurableDeferredLoads`); if it fails, the contexts still waiting for
   * one of them fail, and the next one that uses them builds them again (see
   * `getInstanceHost`).
   */
  private trackDurableDeferredLoad(
    wrapper: InstanceWrapper,
    contextId: ContextId,
    deferredLoad: Promise<unknown>,
  ) {
    if (this.getContextId(contextId, wrapper) === contextId) {
      return;
    }
    const untrackers: Array<() => void> = [];
    this.forEachDurableDependent(wrapper, contextId, (dependent, hostId) => {
      const loadsPerContext =
        this.durableDeferredLoads.get(dependent) ?? new WeakMap();
      const loads = loadsPerContext.get(hostId) ?? new Set();
      loads.add(deferredLoad);
      loadsPerContext.set(hostId, loads);
      this.durableDeferredLoads.set(dependent, loadsPerContext);

      untrackers.push(() => {
        loads.delete(deferredLoad);
        if (loads.size === 0) {
          loadsPerContext.delete(hostId);
        }
      });
    });
    const untrack = () => untrackers.forEach(untrackLoad => untrackLoad());

    deferredLoad.then(untrack, (err: unknown) => {
      this.failedContexts.add(contextId);
      // Looked up again, as a context may have built another dependent with
      // the placeholder in the meantime
      this.forEachDurableDependent(wrapper, contextId, (dependent, hostId) =>
        dependent
          .getExistingInstancesByContextId(hostId)
          .filter(host => host.isResolved || host.isPending)
          .forEach(host => this.failedInstances.set(host, err)),
      );
      untrack();
    });
  }

  /**
   * Makes the given context wait for the running loads that the instance of
   * the wrapper in a durable context was built with (see
   * `trackDurableDeferredLoad`). A running load may defer more of them before
   * it settles (e.g., the load of a property, which is resolved after the
   * constructor dependencies of its provider), so the context waits for those
   * as well.
   */
  private linkDurableDeferredLoads(
    wrapper: InstanceWrapper,
    contextId: ContextId,
    hostContextId: ContextId,
  ) {
    if (
      hostContextId === contextId ||
      !this.durableDeferredLoads.get(wrapper)?.get(hostContextId)
    ) {
      return;
    }
    const instanceHosts = wrapper
      .getExistingInstancesByContextId(hostContextId)
      .filter(instanceHost => !this.failedInstances.has(instanceHost));
    const linkedLoad = this.waitForDurableDeferredLoads(
      wrapper,
      hostContextId,
      instanceHosts,
    );
    // Awaited by `waitForDeferredLoads`, which a context that failed for
    // another reason does not reach
    void linkedLoad.catch(() => undefined);
    this.addDeferredLoad(contextId, linkedLoad);
  }

  /**
   * Waits until no load that the instances of the wrapper in a durable
   * context were built with is running, and throws the error of one that
   * failed. A load that was recorded and failed in between is no longer
   * tracked, so the error it left on the given instances is checked too.
   */
  private async waitForDurableDeferredLoads(
    wrapper: InstanceWrapper,
    hostContextId: ContextId,
    instanceHosts: InstancePerContext<unknown>[],
  ) {
    let deferredLoads: Set<Promise<unknown>> | undefined;
    while (
      (deferredLoads = this.durableDeferredLoads
        .get(wrapper)
        ?.get(hostContextId))?.size
    ) {
      for (const deferredLoad of deferredLoads) {
        await deferredLoad;
      }
    }
    const failedHost = instanceHosts.find(instanceHost =>
      this.failedInstances.has(instanceHost),
    );
    if (failedHost) {
      throw this.failedInstances.get(failedHost);
    }
  }

  private forEachDurableDependent(
    wrapper: InstanceWrapper,
    contextId: ContextId,
    callback: (dependent: InstanceWrapper, hostContextId: ContextId) => void,
  ) {
    for (const dependent of wrapper.getDependents()) {
      const hostContextId = this.getContextId(contextId, dependent);
      if (hostContextId !== contextId) {
        callback(dependent, hostContextId);
      }
    }
  }

  /**
   * Returns the instance of the wrapper for the given context, or a new one
   * when it was built with a provider whose deferred load failed (see
   * `trackDurableDeferredLoad`), so that it is built again. Only for the
   * next contexts: one in which such a load failed gets the error instead, as
   * the loads it still runs would fail on the new instance too, and defer
   * more of them, without end.
   */
  private getInstanceHost<T>(
    wrapper: InstanceWrapper<T>,
    contextId: ContextId,
    inquirerId: string | undefined,
    resolutionContextId: ContextId,
  ): InstancePerContext<T> {
    const instanceHost = wrapper.getInstanceByContextId(contextId, inquirerId);
    if (!instanceHost.isResolved || !this.failedInstances.has(instanceHost)) {
      return instanceHost;
    }
    if (this.failedContexts.has(resolutionContextId)) {
      throw this.failedInstances.get(instanceHost);
    }
    wrapper.removeInstanceByContextId(contextId, inquirerId);
    return wrapper.getInstanceByContextId(contextId, inquirerId);
  }

  /**
   * Whether an error of an optional dependency comes from loading one that
   * exists (e.g., its constructor threw), rather than from looking it up.
   * `@Optional()` only covers a missing provider, so such an error fails the
   * consumer, as it does when the dependencies come from recorded metadata
   * (see `loadCtorMetadata`). This is limited to the instances built for a
   * context, so that an application that starts with a failing optional
   * transient provider still starts.
   */
  private isLoadOfFoundDependency(
    isFound: boolean,
    resolutionContext: ResolutionContext,
  ) {
    return isFound && resolutionContext.contextId !== STATIC_CONTEXT;
  }

  /**
   * A wrapper may be detached while a dependency of it is still loading,
   * e.g., when `ModuleRef#create()` rejects on the first error of its
   * dependencies, or when a lazy module fails to load and is removed before
   * its other providers settle (see `NestContainer#removeModules`). Releases
   * what the dependencies kept for it since.
   */
  private releaseDetachedWrappers(
    wrapper: InstanceWrapper | undefined,
    inquirer: InstanceWrapper | undefined,
  ) {
    if (wrapper?.isDetached) {
      wrapper.detachFromDependencies();
    }
    if (inquirer?.isDetached) {
      inquirer.detachFromDependencies();
    }
  }

  /**
   * As `releaseDetachedWrappers`, once the given loads settle: when one of
   * the dependencies of a wrapper fails, the others keep loading after its
   * consumers have failed, and may be detached by then.
   */
  private releaseDetachedWrappersOnSettle(
    loads: Promise<unknown>[],
    wrapper: InstanceWrapper | undefined,
    inquirer: InstanceWrapper | undefined,
  ) {
    void Promise.allSettled(loads)
      .then(() => this.releaseDetachedWrappers(wrapper, inquirer))
      .catch(err => this.logger.error(err));
  }

  /**
   * A static provider with a forward reference is injected before it is loaded,
   * as a placeholder that its constructor fills later. A factory has none, so
   * its consumers wait for its result, unless the factory already waits for a
   * class that has a forward reference to it as well.
   */
  private isFactoryToAwait(
    wrapper: InstanceWrapper,
    instanceHost: InstancePerContext<unknown>,
    { contextId, inquirer }: ResolutionContext,
  ): boolean {
    if (
      !wrapper.isFactory ||
      wrapper.isTransient ||
      contextId !== STATIC_CONTEXT
    ) {
      return false;
    }
    return !(
      inquirer?.forwardRef &&
      !inquirer.isFactory &&
      instanceHost.settlementSignal?.isCycle(inquirer.id)
    );
  }

  /**
   * Records that the load of the inquirer waits on the given host.
   */
  private insertSettlementRef(
    resolutionContext: ResolutionContext,
    wrapper: InstanceWrapper,
    instanceHost: InstancePerContext<unknown>,
  ) {
    this.getInquirerSignal(resolutionContext)?.insertRef(
      new HostSettlementRef(wrapper.id, instanceHost),
    );
  }

  /**
   * Returns the signal of the load of the inquirer.
   */
  private getInquirerSignal({
    contextId,
    inquirer,
    inquirerSignal: loadSignal,
  }: ResolutionContext): SettlementSignal | undefined {
    // A transient inquirer is loaded once per consumer and context, possibly
    // at the same time, so the edge belongs to the load of this resolution
    return (
      loadSignal ??
      (inquirer?.isTransient
        ? inquirer.settlementSignal
        : inquirer?.getInstanceByContextId(
            this.getContextId(contextId, inquirer),
          ).settlementSignal)
    );
  }

  /**
   * Whether the host of the given signal waits on the load that asks for it.
   */
  private isCycle(
    settlementSignal: SettlementSignal,
    { contextId, inquirer, inquirerSignal: loadSignal }: ResolutionContext,
  ): boolean {
    if (!inquirer) {
      return false;
    }
    // The loads of a transient inquirer share its id, and a transient provider
    // asks for its own transient dependencies on behalf of its inquirer, so
    // only the dependencies of the host tell in both cases
    const onlySignal = inquirer.isTransient
      ? undefined
      : inquirer.getInstanceByContextId(this.getContextId(contextId, inquirer))
          .settlementSignal;
    return onlySignal && (!loadSignal || loadSignal === onlySignal)
      ? settlementSignal.isCycle(inquirer.id, onlySignal)
      : settlementSignal.waitsOn(inquirer.id, loadSignal);
  }

  private getInquirerId(
    inquirer: InstanceWrapper | undefined,
  ): string | undefined {
    return inquirer ? inquirer.id : undefined;
  }

  private createResolutionContext(
    contextId: ContextId,
    inquirer?: InstanceWrapper,
    effectiveInquirerId?: string,
    rootInquirer?: InstanceWrapper,
  ): ResolutionContext {
    return {
      contextId,
      inquirer,
      effectiveInquirerId,
      rootInquirer,
    };
  }

  private getContextInquirerId({
    inquirer,
    effectiveInquirerId,
  }: ResolutionContext): string | undefined {
    return effectiveInquirerId ?? this.getInquirerId(inquirer);
  }

  private isInContext(
    wrapper: InstanceWrapper,
    resolutionContext: ResolutionContext,
  ) {
    return (
      wrapper.isStatic(
        resolutionContext.contextId,
        resolutionContext.inquirer,
        resolutionContext.rootInquirer,
      ) ||
      wrapper.isInRequestScope(
        resolutionContext.contextId,
        resolutionContext.inquirer,
      ) ||
      wrapper.isLazyTransient(
        resolutionContext.contextId,
        resolutionContext.inquirer,
      ) ||
      wrapper.isExplicitlyRequested(
        resolutionContext.contextId,
        resolutionContext.inquirer,
      )
    );
  }

  /**
   * A class whose constructor dependencies are not all built at bootstrap
   * (e.g., one is request-scoped) is not built either, so its properties,
   * which are resolved once it is, are looked up here instead, without
   * creating anything. They decide whether its dependency tree is durable,
   * i.e., in which context its instances are kept, which has to be known
   * before the first request. A property that cannot be found still fails
   * when the class is built.
   */
  private async lookupSkippedProperties(
    wrapper: InstanceWrapper,
    moduleRef: Module,
  ) {
    if (!isNil(wrapper.inject) || !isFunction(wrapper.metatype)) {
      return;
    }
    const properties = this.reflectProperties(wrapper.metatype as Type<any>);
    await Promise.allSettled(
      properties.map(({ key, name }) =>
        this.resolveSingleParam(
          wrapper,
          name as Type | string | symbol,
          { key, name: name as Function | string | symbol },
          moduleRef,
          { contextId: STATIC_CONTEXT },
          key,
        ),
      ),
    );
  }

  /**
   * Request-scoped and transient providers are not created at bootstrap, so
   * their dependencies are only looked up here, without creating anything.
   * A missing dependency then fails at bootstrap rather than on first use.
   * Every lookup is awaited before the first failure is thrown.
   */
  protected async lookupSkippedProviderDependencies(
    wrapper: InstanceWrapper<Injectable>,
    moduleRef: Module,
  ) {
    const isFactoryProvider = !isNil(wrapper.inject);
    if (!isFactoryProvider && !isFunction(wrapper.metatype)) {
      return;
    }
    const [dependencies, optionalDependenciesIds] = isFactoryProvider
      ? this.getFactoryProviderDependencies(wrapper)
      : this.getClassDependencies(wrapper);
    const properties = isFactoryProvider
      ? []
      : this.reflectProperties(wrapper.metatype as Type<any>);

    const lookup = async (
      param: unknown,
      dependencyContext: InjectorDependencyContext,
      keyOrIndex: string | symbol | number,
      isOptional: boolean,
    ) => {
      try {
        await this.resolveSingleParam(
          wrapper,
          param as Type | string | symbol,
          dependencyContext,
          moduleRef,
          { contextId: STATIC_CONTEXT },
          keyOrIndex,
        );
      } catch (err) {
        if (!isOptional) {
          throw err;
        }
      }
    };
    const results = await Promise.allSettled([
      ...dependencies.map((param, index) =>
        lookup(
          param,
          { index, dependencies },
          index,
          optionalDependenciesIds.includes(index),
        ),
      ),
      ...properties.map(({ key, name, isOptional }) =>
        lookup(
          name,
          { key, name: name as Function | string | symbol },
          key,
          !!isOptional,
        ),
      ),
    ]);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) {
      throw failure.reason;
    }
  }

  private shouldSkipProviderLoading(
    wrapper: InstanceWrapper<Injectable>,
    resolutionContext: ResolutionContext,
  ): boolean {
    const isStaticContext = resolutionContext.contextId === STATIC_CONTEXT;
    const hasNoInquirer = !resolutionContext.inquirer;
    const isTopLevelStaticTransientOrRequestProvider =
      hasNoInquirer && (wrapper.isTransient || wrapper.scope === Scope.REQUEST);
    const isStaticInquirerOutsideResolutionContext =
      !!resolutionContext.inquirer &&
      !this.isInContext(
        resolutionContext.inquirer,
        this.createResolutionContext(
          resolutionContext.contextId,
          resolutionContext.inquirer,
          undefined,
          resolutionContext.rootInquirer,
        ),
      );
    const shouldSkipForStaticBootstrap =
      isStaticContext &&
      (isTopLevelStaticTransientOrRequestProvider ||
        isStaticInquirerOutsideResolutionContext);

    return shouldSkipForStaticBootstrap;
  }

  /**
   * For nested TRANSIENT dependencies (TRANSIENT -> TRANSIENT) in non-static contexts,
   * returns parentInquirer to ensure each parent TRANSIENT gets its own instance.
   * This is necessary because in REQUEST/DURABLE scopes, the same TRANSIENT wrapper
   * can be used by multiple parents, causing nested TRANSIENTs to be shared incorrectly.
   * For non-TRANSIENT -> TRANSIENT, returns inquirer (current wrapper being created).
   */
  private getEffectiveInquirer(
    dependency: InstanceWrapper | undefined,
    resolutionContext: ResolutionContext,
    parentInquirer: InstanceWrapper | undefined,
  ): InstanceWrapper | undefined {
    const { inquirer, contextId, rootInquirer } = resolutionContext;
    if (dependency?.isTransient && inquirer?.isTransient && parentInquirer) {
      if (contextId === STATIC_CONTEXT) {
        return rootInquirer ?? parentInquirer;
      }
      return parentInquirer;
    }
    return inquirer;
  }

  private getEffectiveInquirerId(
    dependency: InstanceWrapper | undefined,
    resolutionContext: ResolutionContext,
    parentInquirer: InstanceWrapper | undefined,
  ): string | undefined {
    const { inquirer, effectiveInquirerId } = resolutionContext;
    if (
      dependency?.isTransient &&
      inquirer?.isTransient &&
      parentInquirer &&
      // The provider `INQUIRER` resolves to is looked up by the parent inquirer
      !this.isInquirerRequest(dependency, parentInquirer)
    ) {
      const baseInquirerId =
        effectiveInquirerId ?? this.getInquirerId(parentInquirer);
      return this.getTransientChainId(
        `${baseInquirerId}:${inquirer.id}`,
        dependency,
      );
    }

    const effectiveInquirer = this.getEffectiveInquirer(
      dependency,
      resolutionContext,
      parentInquirer,
    );
    return this.getInquirerId(effectiveInquirer);
  }

  /**
   * Whatever the context, a nested transient instance is stored under the
   * ids of its consumers, outermost first (`<inquirer id>:<transient id>:...`),
   * which gives every transient consumer an instance of its own. When the
   * dependency is already one of those consumers, the providers are circular
   * and the instance meant is the one being created further out: it is stored
   * under the links that precede its own (a leading link under its own id).
   */
  private getTransientChainId(
    chainId: string,
    dependency: InstanceWrapper,
  ): string {
    const chain = chainId.split(':');
    const index = chain.indexOf(dependency.id);
    return index === -1
      ? chainId
      : chain.slice(0, Math.max(index, 1)).join(':');
  }

  private getStaticTransientResolutionContext(
    resolutionContext: ResolutionContext,
    parentInquirer: InstanceWrapper | undefined,
  ): ResolutionContext {
    const { contextId, inquirer, effectiveInquirerId } = resolutionContext;
    if (
      contextId === STATIC_CONTEXT &&
      inquirer?.isTransient &&
      parentInquirer
    ) {
      const baseInquirerId =
        effectiveInquirerId ?? this.getInquirerId(parentInquirer);
      return this.createResolutionContext(
        contextId,
        inquirer,
        `${baseInquirerId}:${inquirer.id}`,
      );
    }
    return resolutionContext;
  }

  private getEffectiveResolutionContext(
    dependency: InstanceWrapper | undefined,
    resolutionContext: ResolutionContext,
    parentInquirer: InstanceWrapper | undefined,
  ): ResolutionContext {
    const effectiveInquirer = this.getEffectiveInquirer(
      dependency,
      resolutionContext,
      parentInquirer,
    );
    const isSameInquirer = effectiveInquirer === resolutionContext.inquirer;
    return {
      ...this.createResolutionContext(
        resolutionContext.contextId,
        effectiveInquirer,
        this.getEffectiveInquirerId(
          dependency,
          resolutionContext,
          parentInquirer,
        ),
        // The root inquirer is the one of `inquirer`
        isSameInquirer ? resolutionContext.rootInquirer : undefined,
      ),
      // The load that waits is still the one of `inquirer`
      inquirerSignal: resolutionContext.inquirerSignal,
      // A factory has no class, so its own consumer stands for it, unless
      // several consumers share the factory
      consumer:
        resolutionContext.inquirer?.isNotMetatype &&
        resolutionContext.inquirer.isTransient
          ? resolutionContext.consumer
          : resolutionContext.inquirer,
    };
  }

  private hasDenseCtorMetadata<T>(
    wrapper: InstanceWrapper<T>,
    inject: InjectorDependency[] | undefined,
    metadata: InstanceWrapper[] | undefined,
  ): boolean {
    if (!metadata) {
      return false;
    }

    // The fast path requires a fully populated metadata array.
    // While another request is still registering dependency metadata,
    // sparse entries here would feed request-scoped factories `undefined`.
    const expectedDepsLength = !isNil(inject)
      ? inject.length
      : wrapper.metatype
        ? this.reflectConstructorParams(wrapper.metatype).length
        : 0;

    if (metadata.length !== expectedDepsLength) {
      return false;
    }

    for (let index = 0; index < expectedDepsLength; index++) {
      if (metadata[index] === undefined) {
        return false;
      }
    }

    return true;
  }

  private hasCompletePropertiesMetadata<T>(
    wrapper: InstanceWrapper<T>,
    metadata: PropertyMetadata[] | undefined,
  ): boolean {
    if (!metadata) {
      return false;
    }

    // The fast path requires every injected property to be registered.
    // While another request is still registering dependency metadata,
    // the missing properties would be left `undefined`.
    const properties = wrapper.metatype
      ? this.reflectProperties(wrapper.metatype as Type<any>)
      : [];

    return properties.every(({ key }) =>
      metadata.some(item => item.key === key),
    );
  }

  private resolveScopedComponentHost(
    item: InstanceWrapper,
    contextId: ContextId,
    inquirer?: InstanceWrapper,
    parentInquirer?: InstanceWrapper,
    inquirerId?: string,
    inquirerSignal?: SettlementSignal,
    consumer?: InstanceWrapper,
  ) {
    return this.isInquirerRequest(item, parentInquirer)
      ? consumer
      : this.resolveComponentHost(
          item.host!,
          item,
          this.getEffectiveResolutionContext(
            item,
            {
              ...this.createResolutionContext(contextId, inquirer, inquirerId),
              inquirerSignal,
              consumer,
            },
            parentInquirer,
          ),
        );
  }

  private isInquirerRequest(
    item: InstanceWrapper,
    parentInquirer: InstanceWrapper | undefined,
  ) {
    return item.isTransient && item.name === INQUIRER && parentInquirer;
  }

  private isInquirer(
    param: unknown,
    parentInquirer: InstanceWrapper | undefined,
  ) {
    return param === INQUIRER && parentInquirer;
  }

  protected addDependencyMetadata(
    keyOrIndex: symbol | string | number,
    hostWrapper: InstanceWrapper,
    instanceWrapper: InstanceWrapper,
  ) {
    if (isSymbol(keyOrIndex) || isString(keyOrIndex)) {
      hostWrapper.addPropertiesMetadata(keyOrIndex, instanceWrapper);
    } else {
      hostWrapper.addCtorMetadata(keyOrIndex, instanceWrapper);
    }
  }

  private getTokenName(token: InjectionToken): string {
    return isFunction(token) ? (token as Function).name : token.toString();
  }

  private printResolvingDependenciesLog(
    token: InjectionToken,
    inquirer?: InstanceWrapper,
  ): void {
    if (!isDebugMode()) {
      return;
    }
    const tokenName = this.getTokenName(token);
    const dependentName =
      (inquirer?.name && inquirer.name.toString?.()) ?? 'unknown';
    const isAlias = dependentName === tokenName;

    const messageToPrint = `Resolving dependency ${clc.cyanBright(
      tokenName,
    )}${clc.green(' in the ')}${clc.yellow(dependentName)}${clc.green(
      ` provider ${isAlias ? '(alias)' : ''}`,
    )}`;

    this.logger.log(messageToPrint);
  }

  private printLookingForProviderLog(
    token: InjectionToken,
    moduleRef: Module,
  ): void {
    if (!isDebugMode()) {
      return;
    }
    const tokenName = this.getTokenName(token);
    const moduleRefName = moduleRef?.metatype?.name ?? 'unknown';
    this.logger.log(
      `Looking for ${clc.cyanBright(tokenName)}${clc.green(
        ' in ',
      )}${clc.magentaBright(moduleRefName)}`,
    );
  }

  private printFoundInModuleLog(
    token: InjectionToken,
    moduleRef: Module,
  ): void {
    if (!isDebugMode()) {
      return;
    }
    const tokenName = this.getTokenName(token);
    const moduleRefName = moduleRef?.metatype?.name ?? 'unknown';
    this.logger.log(
      `Found ${clc.cyanBright(tokenName)}${clc.green(
        ' in ',
      )}${clc.magentaBright(moduleRefName)}`,
    );
  }

  private getContextId(
    contextId: ContextId,
    instanceWrapper: InstanceWrapper,
  ): ContextId {
    return contextId.getParent
      ? contextId.getParent({
          token: instanceWrapper.token,
          // A transient instance belongs to the consumer it was created for,
          // which is not necessarily durable, so it is never shared through
          // a durable sub-tree
          isTreeDurable:
            !instanceWrapper.isTransient &&
            instanceWrapper.isDependencyTreeDurable(),
        })
      : contextId;
  }

  /**
   * An instance kept in another context than the one being resolved (a
   * durable one, see `ContextIdStrategy`) outlives the request it is built
   * for, and is handed to the next requests mapped to that context. When the
   * strategy supplies a payload, that is its `REQUEST`, never the request
   * that the entry point (a controller that is not durable, a middleware, a
   * message handler, ...) registered as the `REQUEST` of the context. A
   * strategy that supplies no payload leaves that request in place, which
   * `warnOnDurableRequestWithoutPayload` reports once per host.
   */
  private shouldInjectDurablePayload(
    dependency: InstanceWrapper | undefined,
    dependent: InstanceWrapper | undefined,
    parentInquirer: InstanceWrapper | undefined,
    contextId: ContextId,
  ): boolean {
    if (dependency?.token !== REQUEST) {
      return false;
    }
    // An instance of a transient provider belongs to its consumer
    const host = dependent?.isTransient ? parentInquirer : dependent;
    if (!host || this.getContextId(contextId, host) === contextId) {
      return false;
    }
    if (isUndefined(contextId.payload)) {
      this.warnOnDurableRequestWithoutPayload(host);
      return false;
    }
    return true;
  }

  private warnOnDurableRequestWithoutPayload(host: InstanceWrapper) {
    // The wrapper of `ModuleRef#create()` carries no token: its instance is
    // kept at the context of the request it was created for and is thrown
    // away with the wrapper, so it is shared with no other caller
    if (isNil(host.token) || durableHostsWithoutPayload.has(host)) {
      return;
    }
    durableHostsWithoutPayload.add(host);
    this.logger.warn(
      DURABLE_REQUEST_WITHOUT_PAYLOAD_MESSAGE(this.getTokenName(host.token)),
    );
  }

  private getNowTimestamp() {
    return performance.now();
  }
}
