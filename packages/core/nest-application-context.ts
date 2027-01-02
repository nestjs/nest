import {
  type INestApplicationContext,
  Logger,
  type LoggerService,
  type LogLevel,
  ShutdownSignal,
} from '@nestjs/common';
import { MESSAGES } from './constants.js';
import { UnknownModuleException } from './errors/exceptions/index.js';
import { createContextId } from './helpers/context-id-factory.js';
import {
  callAppShutdownHook,
  callBeforeAppShutdownHook,
  callModuleBootstrapHook,
  callModuleDestroyHook,
  callModuleInitHook,
} from './hooks/index.js';
import { getInstancesSharedWithPreviousModules } from './hooks/utils/get-instances-shared-with-previous-modules.js';
import { AbstractInstanceResolver } from './injector/abstract-instance-resolver.js';
import { ModuleCompiler } from './injector/compiler.js';
import { NestContainer } from './injector/container.js';
import { Injector } from './injector/injector.js';
import {
  getInstanceLinksHost,
  InstanceLinksHost,
} from './injector/instance-links-host.js';
import { ContextId } from './injector/instance-wrapper.js';
import { Module } from './injector/module.js';
import type { Abstract, DynamicModule, Type } from '@nestjs/common';
import {
  type GetOrResolveOptions,
  type SelectOptions,
  type ShutdownHooksOptions,
  type NestApplicationContextOptions,
  isEmptyArray,
} from '@nestjs/common/internal';

/**
 * @publicApi
 */
export class NestApplicationContext<
  TOptions extends NestApplicationContextOptions =
    NestApplicationContextOptions,
>
  extends AbstractInstanceResolver
  implements INestApplicationContext
{
  protected isInitialized = false;
  protected injector: Injector;
  protected readonly logger = new Logger(NestApplicationContext.name, {
    timestamp: true,
  });

  private shouldFlushLogsOnOverride = false;
  private readonly shutdownCleanupRefs = new Map<
    string,
    (signal: string) => Promise<void>
  >();
  private readonly moduleCompiler: ModuleCompiler;
  protected shutdownPromise?: Promise<void>;
  private receivedSignal = false;
  private _instanceLinksHost: InstanceLinksHost;
  private _moduleRefsForHooksByDistance?: Array<Module>;
  private initializationPromise?: Promise<void>;

  protected get instanceLinksHost() {
    if (!this._instanceLinksHost) {
      this._instanceLinksHost = getInstanceLinksHost(this.container);
    }
    return this._instanceLinksHost;
  }

  constructor(
    protected readonly container: NestContainer,
    protected readonly appOptions: TOptions = {} as TOptions,
    private contextModule: Module | null = null,
    private readonly scope = new Array<Type<any>>(),
  ) {
    super();
    // Like `ModuleRef`, decorate what `resolve()` creates with the container's
    // instrument, so request-scoped and transient providers are instrumented too.
    this.injector = new Injector({
      preview: false,
      instanceDecorator:
        container.contextOptions?.instrument?.instanceDecorator,
    });
    this.moduleCompiler = container.getModuleCompiler();

    if (this.appOptions.preview) {
      this.printInPreviewModeWarning();
    }
  }

  public selectContextModule() {
    const modules = this.container.getModules().values();
    this.contextModule = modules.next().value!;
  }

  /**
   * Allows navigating through the modules tree, for example, to pull out a specific instance from the selected module.
   * @returns {INestApplicationContext}
   */
  public select<T>(
    moduleType: Type<T> | DynamicModule,
    selectOptions?: SelectOptions,
  ): INestApplicationContext {
    const modulesContainer = this.container.getModules();
    const contextModuleCtor = this.contextModule!.metatype;
    const scope = this.scope.concat(contextModuleCtor);

    const moduleTokenFactory = this.container.getModuleTokenFactory();
    const { type, dynamicMetadata } =
      this.moduleCompiler.extractMetadata(moduleType);
    const token = dynamicMetadata
      ? moduleTokenFactory.createForDynamic(
          type,
          dynamicMetadata,
          moduleType as DynamicModule,
        )
      : moduleTokenFactory.createForStatic(type, moduleType as Type);

    const selectedModule = modulesContainer.get(token);
    if (!selectedModule) {
      throw new UnknownModuleException(type.name);
    }

    const options =
      typeof selectOptions?.abortOnError !== 'undefined'
        ? {
            ...this.appOptions,
            ...selectOptions,
          }
        : this.appOptions;

    return new NestApplicationContext(
      this.container,
      options,
      selectedModule,
      scope,
    );
  }

  /**
   * Retrieves an instance of either injectable or controller, otherwise, throws exception.
   * @returns {TResult}
   */
  public get<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
  ): TResult;
  /**
   * Retrieves an instance of either injectable or controller, otherwise, throws exception.
   * @returns {TResult}
   */
  public get<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
    options: {
      strict?: boolean;
      each?: undefined | false;
    },
  ): TResult;
  /**
   * Retrieves a list of instances of either injectables or controllers, otherwise, throws exception.
   * @returns {Array<TResult>}
   */
  public get<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
    options: {
      strict?: boolean;
      each: true;
    },
  ): Array<TResult>;
  /**
   * Retrieves an instance (or a list of instances) of either injectable or controller, otherwise, throws exception.
   * @returns {TResult | Array<TResult>}
   */
  public get<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Abstract<TInput> | string | symbol,
    options: GetOrResolveOptions = { strict: false },
  ): TResult | Array<TResult> {
    return !(options && options.strict)
      ? this.find<TInput, TResult>(typeOrToken, options)
      : this.find<TInput, TResult>(typeOrToken, {
          moduleId: this.contextModule?.id,
          each: options.each,
        });
  }

  /**
   * Resolves transient or request-scoped instance of either injectable or controller, otherwise, throws exception.
   * @returns {Promise<TResult>}
   */
  public resolve<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
  ): Promise<TResult>;
  /**
   * Resolves transient or request-scoped instance of either injectable or controller, otherwise, throws exception.
   * @returns {Promise<TResult>}
   */
  public resolve<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
    contextId?: {
      id: number;
    },
  ): Promise<TResult>;
  /**
   * Resolves transient or request-scoped instance of either injectable or controller, otherwise, throws exception.
   * @returns {Promise<TResult>}
   */
  public resolve<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
    contextId?: {
      id: number;
    },
    options?: {
      strict?: boolean;
      each?: undefined | false;
    },
  ): Promise<TResult>;
  /**
   * Resolves transient or request-scoped instances of either injectables or controllers, otherwise, throws exception.
   * @returns {Promise<Array<TResult>>}
   */
  public resolve<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Function | string | symbol,
    contextId?: {
      id: number;
    },
    options?: {
      strict?: boolean;
      each: true;
    },
  ): Promise<Array<TResult>>;
  /**
   * Resolves transient or request-scoped instance (or a list of instances) of either injectable or controller, otherwise, throws exception.
   * @returns {Promise<TResult | Array<TResult>>}
   */
  public resolve<TInput = any, TResult = TInput>(
    typeOrToken: Type<TInput> | Abstract<TInput> | string | symbol,
    contextId = createContextId(),
    options: GetOrResolveOptions = { strict: false },
  ): Promise<TResult | Array<TResult>> {
    return this.resolvePerContext<TInput, TResult>(
      typeOrToken,
      this.contextModule!,
      contextId,
      options,
    );
  }

  /**
   * Registers the request/context object for a given context ID (DI container sub-tree).
   * @returns {void}
   */
  public registerRequestByContextId<T = any>(request: T, contextId: ContextId) {
    this.container.registerRequestProvider(request, contextId);
  }

  /**
   * Initializes the Nest application.
   * Calls the Nest lifecycle events.
   *
   * @returns {Promise<this>} The NestApplicationContext instance as Promise
   */
  public async init(): Promise<this> {
    if (this.isInitialized) {
      return this;
    }
    this.initializationPromise = this.callInitHook().then(() =>
      this.callBootstrapHook(),
    );
    try {
      await this.initializationPromise;
    } catch (err) {
      // A successful initialization leaves the buffered logs to "useLogger()".
      // A failed one flushes them: "createApplicationContext()" never returns
      // the context to call it on.
      this.flushLogsIfAutoFlushEnabled();
      throw err;
    }

    this.isInitialized = true;
    return this;
  }

  /**
   * Terminates the application
   * @returns {Promise<void>}
   */
  public async close(signal?: string): Promise<void> {
    await this.shutdown(signal);
  }

  /**
   * Runs the shutdown sequence, at most once per cycle. Callers that arrive
   * while a shutdown is already in flight - a process signal delivered during
   * an explicit `close()`, or the other way round - await the very same
   * promise instead of starting a second, concurrent teardown.
   *
   * @param {string} [signal] The system signal that triggered the shutdown
   * @returns {Promise<void>}
   */
  protected shutdown(signal?: string): Promise<void> {
    this.shutdownPromise ??= this.runShutdownSequence(signal).finally(() => {
      // Let the context be shut down again once this cycle has settled,
      // successfully or not.
      this.shutdownPromise = undefined;
    });
    return this.shutdownPromise;
  }

  private async runShutdownSequence(signal?: string): Promise<void> {
    // A shutdown that arrives during initialization waits for it to settle.
    // A failed initialization must not stop the teardown: its error already
    // went to the caller of `init()`, and the hooks below release what the
    // partial startup acquired (connection pools, timers, sockets).
    await this.initializationPromise?.catch(() => undefined);
    await this.prepareClose();
    await this.callDestroyHook();
    await this.callBeforeShutdownHook(signal);
    await this.dispose();
    await this.callShutdownHook(signal);
    this.unsubscribeFromProcessSignals();
  }

  /**
   * Sets custom logger service.
   * Flushes buffered logs if auto flush is on.
   * @returns {void}
   */
  public useLogger(logger: LoggerService | LogLevel[] | false) {
    Logger.overrideLogger(logger);

    if (this.shouldFlushLogsOnOverride) {
      this.flushLogs();
    }
  }

  /**
   * Prints buffered logs and detaches buffer.
   * @returns {void}
   */
  public flushLogs() {
    Logger.flush();
  }

  protected flushLogsIfAutoFlushEnabled() {
    if (this.appOptions?.autoFlushLogs ?? true) {
      this.flushLogs();
    }
  }

  /**
   * Define that it must flush logs right after defining a custom logger.
   */
  public flushLogsOnOverride() {
    this.shouldFlushLogsOnOverride = true;
  }

  /**
   * Enables the usage of shutdown hooks. Will call the
   * `onApplicationShutdown` function of a provider if the
   * process receives a shutdown signal.
   *
   * Repeated calls are idempotent per signal. Shutdown hooks can be
   * re-enabled after the application context has been closed.
   *
   * @param {ShutdownSignal[]} [signals=[]] The system signals it should listen to
   * @param {ShutdownHooksOptions} [options={}] Options for configuring shutdown hooks behavior
   *
   * @returns {this} The Nest application context instance
   */
  public enableShutdownHooks(
    signals: (ShutdownSignal | string)[] = [],
    options: ShutdownHooksOptions = {},
  ): this {
    if (!signals || isEmptyArray(signals)) {
      signals = Object.values(ShutdownSignal);
    }

    signals = Array.from(
      new Set(
        signals.map((signal: string) => signal.toString().toUpperCase().trim()),
      ),
    ).filter(signal => !this.shutdownCleanupRefs.has(signal));

    this.listenToShutdownSignals(signals, options);
    return this;
  }

  protected async prepareClose(): Promise<void> {
    // Nest application context has no server
    // to signal, therefore just call a noop
    return Promise.resolve();
  }

  protected async dispose(): Promise<void> {
    // Nest application context has no server
    // to dispose, therefore just call a noop
    return Promise.resolve();
  }

  /**
   * Listens to shutdown signals by listening to
   * process events
   *
   * @param {string[]} signals The system signals it should listen to
   * @param {ShutdownHooksOptions} options Options for configuring shutdown hooks behavior
   */
  protected listenToShutdownSignals(
    signals: string[],
    options: ShutdownHooksOptions = {},
  ) {
    const cleanup = async (signal: string) => {
      try {
        if (this.receivedSignal) {
          // Another signal's handler is already shutting down and will
          // terminate the process.
          return;
        }
        this.receivedSignal = true;
        await this.shutdown(signal).finally(() => {
          this.receivedSignal = false;
        });

        if (options.useProcessExit) {
          // Use process.exit() to ensure the 'exit' event is properly triggered.
          // This is required for async loggers (like Pino with transports)
          // to flush their buffers before the process terminates.
          process.exit(0);
        } else {
          process.kill(process.pid, signal);
        }
      } catch (err) {
        Logger.error(
          MESSAGES.ERROR_DURING_SHUTDOWN,
          (err as Error)?.stack,
          NestApplicationContext.name,
        );
        process.exit(1);
      }
    };
    signals.forEach((signal: string) => {
      this.shutdownCleanupRefs.set(signal, cleanup);
      process.on(signal as any, cleanup);
    });
  }

  /**
   * Unsubscribes from shutdown signals (process events)
   */
  protected unsubscribeFromProcessSignals() {
    this.shutdownCleanupRefs.forEach((cleanup, signal) => {
      process.removeListener(signal, cleanup);
    });
    this.shutdownCleanupRefs.clear();
  }

  /**
   * Calls the `onModuleInit` function on the registered
   * modules and its children.
   */
  protected async callInitHook(): Promise<void> {
    const modulesSortedByDistance = this.getModulesToTriggerHooksOn();
    const calledInstances = new Set<unknown>();
    for (const module of modulesSortedByDistance) {
      await callModuleInitHook(module, calledInstances);
    }
  }

  /**
   * Calls the `onModuleDestroy` function on the registered
   * modules and its children.
   */
  protected async callDestroyHook(): Promise<void> {
    const modulesSortedByDistance = this.getModulesToTriggerHooksOn();
    const sharedInstances = getInstancesSharedWithPreviousModules(
      modulesSortedByDistance,
    );

    for (const module of [...modulesSortedByDistance].reverse()) {
      await callModuleDestroyHook(module, sharedInstances.get(module));
    }
  }

  /**
   * Calls the `onApplicationBootstrap` function on the registered
   * modules and its children.
   */
  protected async callBootstrapHook(): Promise<void> {
    const modulesSortedByDistance = this.getModulesToTriggerHooksOn();
    const calledInstances = new Set<unknown>();
    for (const module of modulesSortedByDistance) {
      await callModuleBootstrapHook(module, calledInstances);
    }
  }

  /**
   * Calls the `onApplicationShutdown` function on the registered
   * modules and children.
   */
  protected async callShutdownHook(signal?: string): Promise<void> {
    const modulesSortedByDistance = this.getModulesToTriggerHooksOn();
    const sharedInstances = getInstancesSharedWithPreviousModules(
      modulesSortedByDistance,
    );

    for (const module of [...modulesSortedByDistance].reverse()) {
      await callAppShutdownHook(module, signal, sharedInstances.get(module));
    }
  }

  /**
   * Calls the `beforeApplicationShutdown` function on the registered
   * modules and children.
   */
  protected async callBeforeShutdownHook(signal?: string): Promise<void> {
    const modulesSortedByDistance = this.getModulesToTriggerHooksOn();
    const sharedInstances = getInstancesSharedWithPreviousModules(
      modulesSortedByDistance,
    );

    for (const module of [...modulesSortedByDistance].reverse()) {
      await callBeforeAppShutdownHook(
        module,
        signal,
        sharedInstances.get(module),
      );
    }
  }

  protected assertNotInPreviewMode(methodName: string) {
    if (this.appOptions.preview) {
      const error = `Calling the "${methodName}()" method in preview mode is not supported.`;
      this.logger.error(error);
      throw new Error(error);
    }
  }

  private getModulesToTriggerHooksOn(): Module[] {
    if (this._moduleRefsForHooksByDistance) {
      return this._moduleRefsForHooksByDistance;
    }
    const modulesContainer = this.container.getModules();
    this.prioritizeGlobalModules(modulesContainer);
    const modulesSortedByDistance = Array.from(modulesContainer.values()).sort(
      (a, b) => b.hooksPriority - a.hooksPriority || b.distance - a.distance,
    );

    this._moduleRefsForHooksByDistance = this.appOptions?.preview
      ? modulesSortedByDistance.filter(moduleRef => moduleRef.initOnPreview)
      : modulesSortedByDistance;
    return this._moduleRefsForHooksByDistance;
  }

  /**
   * Hooks of global modules run before those of other modules, in order of
   * registration, each one after the modules it injects from. The
   * imports are not followed, as they do not tell which module needs which: a
   * global module can be used without being imported. Modules that inject from
   * each other keep their order, as neither can come first for both.
   */
  private prioritizeGlobalModules(modules: Map<string, Module>) {
    const dependencies = new Map<Module, Set<Module>>();
    const getDependencies = (moduleRef: Module) => {
      let hosts = dependencies.get(moduleRef);
      if (!hosts) {
        hosts = this.getModulesInjectedInto(moduleRef);
        dependencies.set(moduleRef, hosts);
      }
      return hosts;
    };
    const dependsOn = (
      moduleRef: Module,
      target: Module,
      seen = new Set<Module>(),
    ): boolean =>
      moduleRef === target ||
      (!seen.has(moduleRef) &&
        !!seen.add(moduleRef) &&
        [...getDependencies(moduleRef)].some(item =>
          dependsOn(item, target, seen),
        ));

    const sorted = new Set<Module>();
    const visit = (moduleRef: Module) => {
      if (sorted.has(moduleRef)) {
        return;
      }
      getDependencies(moduleRef).forEach(
        item => !dependsOn(item, moduleRef) && visit(item),
      );
      sorted.add(moduleRef);
    };
    modules.forEach(moduleRef => moduleRef.isGlobal && visit(moduleRef));

    let priority = sorted.size;
    sorted.forEach(moduleRef => (moduleRef.hooksPriority = priority--));
  }

  private getModulesInjectedInto(moduleRef: Module): Set<Module> {
    const hosts = new Set<Module>();
    for (const wrapper of [
      ...moduleRef.providers.values(),
      ...moduleRef.controllers.values(),
      ...moduleRef.injectables.values(),
      ...moduleRef.middlewares.values(),
    ]) {
      for (const dependency of [
        ...(wrapper.getCtorMetadata() ?? []),
        ...(wrapper.getPropertiesMetadata() ?? []).map(item => item.wrapper),
      ]) {
        if (dependency?.host && dependency.host !== moduleRef) {
          hosts.add(dependency.host);
        }
      }
    }
    return hosts;
  }

  private printInPreviewModeWarning() {
    this.logger.warn('------------------------------------------------');
    this.logger.warn('Application is running in the PREVIEW mode!');
    this.logger.warn('Providers/controllers will not be instantiated.');
    this.logger.warn('------------------------------------------------');
  }
}
