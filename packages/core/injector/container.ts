import type { DynamicModule, Provider } from '@nestjs/common';
import { ApplicationConfig } from '../application-config.js';
import { DiscoverableMetaHostCollection } from '../discovery/discoverable-meta-host-collection.js';
import {
  CircularDependencyException,
  UndefinedForwardRefException,
  UnknownModuleException,
} from '../errors/exceptions/index.js';
import { InitializeOnPreviewAllowlist } from '../inspector/initialize-on-preview.allowlist.js';
import { SerializedGraph } from '../inspector/serialized-graph.js';
import { REQUEST } from '../router/request/request-constants.js';
import { ModuleCompiler, ModuleFactory } from './compiler.js';
import type { Injector } from './injector.js';
import { ContextId } from './instance-wrapper.js';
import { InternalCoreModule } from './internal-core-module/internal-core-module.js';
import { InternalProvidersStorage } from './internal-providers-storage.js';
import { Module } from './module.js';
import { ModulesContainer } from './modules-container.js';
import { ByReferenceModuleOpaqueKeyFactory } from './opaque-key-factory/by-reference-module-opaque-key-factory.js';
import { DeepHashedModuleOpaqueKeyFactory } from './opaque-key-factory/deep-hashed-module-opaque-key-factory.js';
import { invalidateInstanceLinks } from './instance-links-host.js';
import { ModuleOpaqueKeyFactory } from './opaque-key-factory/interfaces/module-opaque-key-factory.interface.js';
import {
  type EnhancerSubtype,
  GLOBAL_MODULE_METADATA,
  isNil,
  type NestApplicationContextOptions,
} from '@nestjs/common/internal';
import type { InjectionToken, Type } from '@nestjs/common';

type ModuleMetatype = Type<any> | DynamicModule | Promise<DynamicModule>;
type ModuleScope = Type<any>[];

export class NestContainer {
  private readonly globalModules = new Set<Module>();
  private readonly modules = new ModulesContainer();
  private readonly replacements: Array<{
    toReplace: any;
    options: { scope: any[] | null; isProvider?: boolean };
  }> = [];
  private lazyInjector?: Injector;
  private readonly dynamicModulesMetadata = new Map<
    string,
    Partial<DynamicModule>
  >();
  private readonly internalProvidersStorage = new InternalProvidersStorage();
  private readonly _serializedGraph = new SerializedGraph();
  private moduleCompiler: ModuleCompiler;
  private internalCoreModule: Module;

  constructor(
    private readonly _applicationConfig:
      ApplicationConfig | undefined = undefined,
    private readonly _contextOptions:
      NestApplicationContextOptions | undefined = undefined,
  ) {
    const moduleOpaqueKeyFactory =
      this._contextOptions?.moduleIdGeneratorAlgorithm === 'deep-hash'
        ? new DeepHashedModuleOpaqueKeyFactory()
        : new ByReferenceModuleOpaqueKeyFactory({
            keyGenerationStrategy: this._contextOptions?.snapshot
              ? 'shallow'
              : 'random',
          });
    this.moduleCompiler = new ModuleCompiler(moduleOpaqueKeyFactory);
  }

  get serializedGraph(): SerializedGraph {
    return this._serializedGraph;
  }

  get applicationConfig(): ApplicationConfig | undefined {
    return this._applicationConfig;
  }

  get contextOptions(): NestApplicationContextOptions | undefined {
    return this._contextOptions;
  }

  public setHttpAdapter(httpAdapter: any) {
    this.internalProvidersStorage.httpAdapter = httpAdapter;

    if (!this.internalProvidersStorage.httpAdapterHost) {
      return;
    }
    const host = this.internalProvidersStorage.httpAdapterHost;
    host.httpAdapter = httpAdapter;
  }

  public getHttpAdapterRef() {
    return this.internalProvidersStorage.httpAdapter;
  }

  public getHttpAdapterHostRef() {
    return this.internalProvidersStorage.httpAdapterHost;
  }

  public async addModule(
    metatype: ModuleMetatype,
    scope: ModuleScope,
    insertedModules?: Module[],
  ): Promise<
    | {
        moduleRef: Module;
        inserted: boolean;
      }
    | undefined
  > {
    // In DependenciesScanner#scanForModules we already check for undefined or invalid modules
    // We still need to catch the edge-case of `forwardRef(() => undefined)`
    if (!metatype) {
      throw new UndefinedForwardRefException(scope);
    }
    const { type, dynamicMetadata, token } =
      await this.moduleCompiler.compile(metatype);
    if (this.modules.has(token)) {
      return {
        moduleRef: this.modules.get(token)!,
        inserted: false,
      };
    }

    const moduleRef = await this.setModule(
      {
        token,
        type,
        dynamicMetadata,
      },
      scope,
      insertedModules,
    );
    return {
      moduleRef,
      inserted: true,
    };
  }

  public async replaceModule(
    metatypeToReplace: ModuleMetatype,
    newMetatype: ModuleMetatype,
    scope: ModuleScope,
    insertedModules?: Module[],
  ): Promise<
    | {
        moduleRef: Module;
        inserted: boolean;
      }
    | undefined
  > {
    // In DependenciesScanner#scanForModules we already check for undefined or invalid modules
    // We still need to catch the edge-case of `forwardRef(() => undefined)`
    if (!metatypeToReplace || !newMetatype) {
      throw new UndefinedForwardRefException(scope);
    }

    const { token } = await this.moduleCompiler.compile(metatypeToReplace);
    const { type, dynamicMetadata } =
      await this.moduleCompiler.compile(newMetatype);

    return {
      moduleRef: await this.setModule(
        {
          token,
          type,
          dynamicMetadata,
        },
        scope,
        insertedModules,
      ),
      inserted: true,
    };
  }

  private async setModule(
    { token, dynamicMetadata, type }: ModuleFactory,
    scope: ModuleScope,
    insertedModules?: Module[],
  ): Promise<Module> {
    const moduleRef = new Module(type, this);
    moduleRef.token = token;
    moduleRef.initOnPreview = this.shouldInitOnPreview(type);
    this.modules.set(token, moduleRef);
    insertedModules?.push(moduleRef);

    const updatedScope = ([] as ModuleScope).concat(scope, type);
    await this.addDynamicMetadata(
      token,
      dynamicMetadata!,
      updatedScope,
      insertedModules,
    );

    if (this.isGlobalModule(type, dynamicMetadata)) {
      moduleRef.isGlobal = true;

      // Set global module distance to MAX_VALUE to ensure their lifecycle hooks
      // are always executed first (when initializing the application)
      moduleRef.distance = Number.MAX_VALUE;
      this.addGlobalModule(moduleRef);
    }

    return moduleRef;
  }

  public async addDynamicMetadata(
    token: string,
    dynamicModuleMetadata: Partial<DynamicModule>,
    scope: Type<any>[],
    insertedModules?: Module[],
  ) {
    if (!dynamicModuleMetadata) {
      return;
    }
    this.dynamicModulesMetadata.set(token, dynamicModuleMetadata);

    const { imports } = dynamicModuleMetadata;
    await this.addDynamicModules(imports!, scope, insertedModules);
  }

  public async addDynamicModules(
    modules: any[],
    scope: Type<any>[],
    insertedModules?: Module[],
  ) {
    if (!modules) {
      return;
    }
    const results = await Promise.allSettled(
      modules.map(module => this.addModule(module, scope, insertedModules)),
    );
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (rejected) {
      throw rejected.reason;
    }
  }

  public isGlobalModule(
    metatype: Type<any>,
    dynamicMetadata?: Partial<DynamicModule>,
  ): boolean {
    if (dynamicMetadata && dynamicMetadata.global) {
      return true;
    }
    return !!Reflect.getMetadata(GLOBAL_MODULE_METADATA, metatype);
  }

  public addGlobalModule(module: Module) {
    this.globalModules.add(module);
  }

  public getModules(): ModulesContainer {
    return this.modules;
  }

  public getModuleCompiler(): ModuleCompiler {
    return this.moduleCompiler;
  }

  public getModuleByKey(moduleKey: string): Module | undefined {
    return this.modules.get(moduleKey);
  }

  public getInternalCoreModuleRef(): Module | undefined {
    return this.internalCoreModule;
  }

  public async addImport(
    relatedModule: Type<any> | DynamicModule,
    token: string,
  ) {
    if (!this.modules.has(token)) {
      return;
    }
    const moduleRef = this.modules.get(token)!;
    const { token: relatedModuleToken } =
      await this.moduleCompiler.compile(relatedModule);
    const related = this.modules.get(relatedModuleToken)!;
    moduleRef.addImport(related);
  }

  public addProvider(
    provider: Provider,
    token: string,
    enhancerSubtype?: EnhancerSubtype,
  ): string | symbol | Function {
    const moduleRef = this.modules.get(token);
    if (!provider) {
      throw new CircularDependencyException(moduleRef?.metatype.name);
    }
    if (!moduleRef) {
      throw new UnknownModuleException();
    }
    const replacedRef = moduleRef.providers.get(
      moduleRef.isCustomProvider(provider) ? provider.provide : provider,
    );
    const providerKey = moduleRef.addProvider(provider, enhancerSubtype!);
    const providerRef = moduleRef.getProviderByKey(providerKey);

    if (replacedRef && replacedRef !== providerRef) {
      // The module keeps the later provider of a token, so the replaced one
      // is never instantiated and must not be discovered
      DiscoverableMetaHostCollection.removeInstanceWrappers(this.modules, [
        replacedRef,
      ]);
    }
    DiscoverableMetaHostCollection.inspectProvider(this.modules, providerRef);

    return providerKey as Function;
  }

  public addInjectable(
    injectable: Provider,
    token: string,
    enhancerSubtype: EnhancerSubtype,
    host?: InjectionToken,
  ) {
    if (!this.modules.has(token)) {
      throw new UnknownModuleException();
    }
    const moduleRef = this.modules.get(token)!;
    return moduleRef.addInjectable(injectable, enhancerSubtype, host);
  }

  public addExportedProviderOrModule(
    toExport: Type<any> | DynamicModule,
    token: string,
  ) {
    if (!this.modules.has(token)) {
      throw new UnknownModuleException();
    }
    const moduleRef = this.modules.get(token)!;
    if (isNil(toExport)) {
      throw new CircularDependencyException(moduleRef.metatype.name);
    }
    moduleRef.addExportedProviderOrModule(toExport);
  }

  public addController(controller: Type<any>, token: string) {
    if (!this.modules.has(token)) {
      throw new UnknownModuleException();
    }
    const moduleRef = this.modules.get(token)!;
    if (isNil(controller)) {
      throw new CircularDependencyException(moduleRef.metatype.name);
    }
    const replacedRef = moduleRef.controllers.get(controller);
    moduleRef.addController(controller);

    const controllerRef = moduleRef.controllers.get(controller)!;
    if (replacedRef && replacedRef !== controllerRef) {
      DiscoverableMetaHostCollection.removeInstanceWrappers(this.modules, [
        replacedRef,
      ]);
    }
    DiscoverableMetaHostCollection.inspectController(
      this.modules,
      controllerRef,
    );
  }

  public clear() {
    this.modules.clear();
  }

  public removeModules(modules: Iterable<Module>) {
    for (const moduleRef of modules) {
      if (this.modules.get(moduleRef.token) !== moduleRef) {
        continue;
      }
      this.modules.delete(moduleRef.token);
      invalidateInstanceLinks(this.modules);
      this.globalModules.delete(moduleRef);
      this.dynamicModulesMetadata.delete(moduleRef.token);
      this.modules.forEach(module => module.imports.delete(moduleRef));
      DiscoverableMetaHostCollection.removeInstanceWrappers(this.modules, [
        ...moduleRef.providers.values(),
        ...moduleRef.controllers.values(),
      ]);
      // The providers of the remaining modules must not keep the removed ones
      // as their dependents, nor the transient instances created for them
      [
        ...moduleRef.providers.values(),
        ...moduleRef.injectables.values(),
        ...moduleRef.controllers.values(),
      ].forEach(wrapper => wrapper.detachFromDependencies());
    }
  }

  public replace(
    toReplace: any,
    options: { scope: any[] | null; isProvider?: boolean },
  ) {
    this.replacements.push({ toReplace, options });
    this.modules.forEach(moduleRef =>
      this.replaceInModule(moduleRef, toReplace, options),
    );
  }

  /**
   * Repeats the `replace()` calls made so far on modules that were added
   * after them (see `LazyModuleLoader`).
   */
  public applyReplacements(modules: Map<string, Module>) {
    modules.forEach(moduleRef =>
      this.replacements.forEach(({ toReplace, options }) =>
        this.replaceInModule(moduleRef, toReplace, options),
      ),
    );
  }

  /**
   * Registers the injector that `LazyModuleLoader` creates instances with.
   * The testing package uses it to apply `useMocker()` to lazy loaded
   * modules. When none is registered, the loader uses a plain injector.
   */
  public setLazyInjector(injector: Injector) {
    this.lazyInjector = injector;
  }

  public getLazyInjector(): Injector | undefined {
    return this.lazyInjector;
  }

  private replaceInModule(
    moduleRef: Module,
    toReplace: any,
    options: { scope: any[] | null; isProvider?: boolean },
  ) {
    const providerRef = options.isProvider
      ? moduleRef.providers.get(toReplace)
      : undefined;
    moduleRef.replace(toReplace, options);
    if (providerRef) {
      // The wrapper now stands for another class or value, so it must be
      // discovered by the metadata of that one, not of the replaced class
      DiscoverableMetaHostCollection.removeInstanceWrappers(this.modules, [
        providerRef,
      ]);
      DiscoverableMetaHostCollection.inspectProvider(this.modules, providerRef);
    }
  }

  public bindGlobalScope() {
    this.modules.forEach(moduleRef => this.bindGlobalsToImports(moduleRef));
  }

  public bindGlobalsToImports(moduleRef: Module) {
    this.globalModules.forEach(globalModule =>
      this.bindGlobalModuleToModule(moduleRef, globalModule),
    );
  }

  public bindGlobalModuleToModule(target: Module, globalModule: Module) {
    if (target === globalModule || target === this.internalCoreModule) {
      return;
    }
    target.addImport(globalModule);
  }

  public getDynamicMetadataByToken(token: string): Partial<DynamicModule>;
  public getDynamicMetadataByToken<
    K extends Exclude<keyof DynamicModule, 'global' | 'module'>,
  >(token: string, metadataKey: K): DynamicModule[K];
  public getDynamicMetadataByToken(
    token: string,
    metadataKey?: Exclude<keyof DynamicModule, 'global' | 'module'>,
  ) {
    const metadata = this.dynamicModulesMetadata.get(token);
    return metadataKey ? (metadata?.[metadataKey] ?? []) : metadata;
  }

  public registerCoreModuleRef(moduleRef: Module) {
    this.internalCoreModule = moduleRef;
    this.modules[InternalCoreModule.name] = moduleRef;
  }

  public getModuleTokenFactory(): ModuleOpaqueKeyFactory {
    return this.moduleCompiler.moduleOpaqueKeyFactory;
  }

  public registerRequestProvider<T = any>(request: T, contextId: ContextId) {
    const wrapper = this.internalCoreModule.getProviderByKey(REQUEST);
    wrapper.setInstanceByContextId(contextId, {
      instance: request,
      isResolved: true,
    });
  }

  private shouldInitOnPreview(type: Type) {
    return InitializeOnPreviewAllowlist.has(type);
  }
}
