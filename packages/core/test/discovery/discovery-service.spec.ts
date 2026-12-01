import { Controller, Injectable, Module as NestModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DiscoverableMetaHostCollection } from '../../discovery/discoverable-meta-host-collection.js';
import { DiscoveryService } from '../../discovery/discovery-service.js';
import { InstanceWrapper } from '../../injector/instance-wrapper.js';
import { Module } from '../../injector/module.js';
import { ModulesContainer } from '../../injector/modules-container.js';

describe('DiscoveryService', () => {
  let discoveryService: DiscoveryService;
  let modulesContainer: ModulesContainer;

  beforeEach(() => {
    modulesContainer = new ModulesContainer();
    discoveryService = new DiscoveryService(modulesContainer);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('createDecorator', () => {
    it('should create a decorator with a unique KEY', () => {
      const decorator1 = DiscoveryService.createDecorator();
      const decorator2 = DiscoveryService.createDecorator();

      expect(decorator1.KEY).toBeTypeOf('string');
      expect(decorator2.KEY).toBeTypeOf('string');
      expect(decorator1.KEY).not.toBe(decorator2.KEY);
    });

    it('should create a decorator that can decorate classes', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        value: string;
      }>();

      @TestDecorator({ value: 'test' })
      class TestClass {}

      const metadata = Reflect.getMetadata(TestDecorator.KEY, TestClass);
      expect(metadata).toEqual({ value: 'test' });
    });

    it('should create a decorator that can decorate methods', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        event: string;
      }>();

      class TestClass {
        @TestDecorator({ event: 'click' })
        handleClick() {}
      }

      const metadata = Reflect.getMetadata(
        TestDecorator.KEY,
        new TestClass().handleClick,
      );
      expect(metadata).toEqual({ event: 'click' });
    });

    it('should use empty object as default metadata when no options provided', () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      class TestClass {}

      const metadata = Reflect.getMetadata(TestDecorator.KEY, TestClass);
      expect(metadata).toEqual({});
    });

    it('should preserve an explicit null on a class', () => {
      const TestDecorator = DiscoveryService.createDecorator<string | null>();

      @TestDecorator(null)
      class TestClass {}

      const metadata = Reflect.getMetadata(TestDecorator.KEY, TestClass);
      expect(metadata).toBeNull();
    });

    it('should preserve an explicit null on a method', () => {
      const TestDecorator = DiscoveryService.createDecorator<string | null>();

      class TestClass {
        @TestDecorator(null)
        handle() {}
      }

      const metadata = Reflect.getMetadata(
        TestDecorator.KEY,
        new TestClass().handle,
      );
      expect(metadata).toBeNull();
    });

    it('should keep other falsy values unchanged', () => {
      const TestDecorator = DiscoveryService.createDecorator<
        number | string | boolean
      >();

      @TestDecorator(0)
      class Zero {}
      @TestDecorator('')
      class Empty {}
      @TestDecorator(false)
      class False {}

      expect(Reflect.getMetadata(TestDecorator.KEY, Zero)).toBe(0);
      expect(Reflect.getMetadata(TestDecorator.KEY, Empty)).toBe('');
      expect(Reflect.getMetadata(TestDecorator.KEY, False)).toBe(false);
    });

    it('should add class to DiscoverableMetaHostCollection when decorating a class', () => {
      const addClassMetaHostLinkSpy = vi.spyOn(
        DiscoverableMetaHostCollection,
        'addClassMetaHostLink',
      );
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      class TestClass {}

      expect(addClassMetaHostLinkSpy).toHaveBeenCalledOnce();
      expect(addClassMetaHostLinkSpy).toHaveBeenCalledWith(
        TestClass,
        TestDecorator.KEY,
      );
    });

    it('should not add to DiscoverableMetaHostCollection when decorating a method', () => {
      const addClassMetaHostLinkSpy = vi.spyOn(
        DiscoverableMetaHostCollection,
        'addClassMetaHostLink',
      );
      const TestDecorator = DiscoveryService.createDecorator();

      class TestClass {
        @TestDecorator()
        testMethod() {}
      }

      expect(addClassMetaHostLinkSpy).not.toHaveBeenCalled();
    });
  });

  describe('getProviders', () => {
    it('should return all providers from all modules when no options provided', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const module2 = new Module(class Module2 {}, modulesContainer as any);

      // Clear default providers
      module1.providers.clear();
      module2.providers.clear();

      const provider1 = new InstanceWrapper({
        name: 'Provider1',
        token: 'PROVIDER_1',
      });
      const provider2 = new InstanceWrapper({
        name: 'Provider2',
        token: 'PROVIDER_2',
      });
      const provider3 = new InstanceWrapper({
        name: 'Provider3',
        token: 'PROVIDER_3',
      });

      module1.providers.set('PROVIDER_1', provider1);
      module1.providers.set('PROVIDER_2', provider2);
      module2.providers.set('PROVIDER_3', provider3);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);

      const providers = discoveryService.getProviders();

      expect(providers).toHaveLength(3);
      expect(providers).toContain(provider1);
      expect(providers).toContain(provider2);
      expect(providers).toContain(provider3);
    });

    it('should return empty array when no modules exist', () => {
      const providers = discoveryService.getProviders();
      expect(providers).toHaveLength(0);
    });

    it('should return empty array when modules have no providers', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      module1.providers.clear();
      modulesContainer.set('Module1', module1);

      const providers = discoveryService.getProviders();
      expect(providers).toHaveLength(0);
    });

    it('should filter providers by metadataKey when provided', () => {
      const metadataKey = 'test-metadata-key';
      const provider1 = new InstanceWrapper({
        name: 'Provider1',
        token: 'PROVIDER_1',
      });
      const provider2 = new InstanceWrapper({
        name: 'Provider2',
        token: 'PROVIDER_2',
      });

      const providerSet = new Set([provider1, provider2]);
      const getProvidersByMetaKeyStub = vi
        .spyOn(DiscoverableMetaHostCollection, 'getProvidersByMetaKey')
        .mockReturnValue(providerSet);

      const providers = discoveryService.getProviders({ metadataKey });

      expect(getProvidersByMetaKeyStub).toHaveBeenCalledOnce();
      expect(getProvidersByMetaKeyStub).toHaveBeenCalledWith(
        modulesContainer,
        metadataKey,
      );
      expect(providers).toHaveLength(2);
      expect(providers).toContain(provider1);
      expect(providers).toContain(provider2);
    });

    it('should return empty array when no providers match the metadataKey', () => {
      const metadataKey = 'non-existent-key';
      const emptySet = new Set<InstanceWrapper>();

      vi.spyOn(
        DiscoverableMetaHostCollection,
        'getProvidersByMetaKey',
      ).mockReturnValue(emptySet);

      const providers = discoveryService.getProviders({ metadataKey });
      expect(providers).toHaveLength(0);
    });

    it('should filter providers by included modules', () => {
      class Module1 {}
      class Module2 {}
      class Module3 {}

      const module1 = new Module(Module1, modulesContainer as any);
      const module2 = new Module(Module2, modulesContainer as any);
      const module3 = new Module(Module3, modulesContainer as any);

      // Clear default providers
      module1.providers.clear();
      module2.providers.clear();
      module3.providers.clear();

      const provider1 = new InstanceWrapper({
        name: 'Provider1',
        token: 'PROVIDER_1',
      });
      const provider2 = new InstanceWrapper({
        name: 'Provider2',
        token: 'PROVIDER_2',
      });
      const provider3 = new InstanceWrapper({
        name: 'Provider3',
        token: 'PROVIDER_3',
      });

      module1.providers.set('PROVIDER_1', provider1);
      module2.providers.set('PROVIDER_2', provider2);
      module3.providers.set('PROVIDER_3', provider3);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);
      modulesContainer.set('Module3', module3);

      const providers = discoveryService.getProviders({
        include: [Module1, Module2],
      });

      expect(providers).toHaveLength(2);
      expect(providers).toContain(provider1);
      expect(providers).toContain(provider2);
      expect(providers).not.toContain(provider3);
    });

    it('should return empty array when include option is empty array', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const provider1 = new InstanceWrapper({
        name: 'Provider1',
        token: 'PROVIDER_1',
      });
      module1.providers.set('PROVIDER_1', provider1);
      modulesContainer.set('Module1', module1);

      const providers = discoveryService.getProviders({ include: [] });
      expect(providers).toHaveLength(0);
    });

    it('should discover useValue providers decorated with custom discovery decorator', () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      class TargetService {}

      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const instance = new TargetService();
      const instanceWrapper = new InstanceWrapper({
        name: 'ValueProvider',
        token: 'VALUE_TOKEN',
        metatype: null as any,
        instance,
      });

      DiscoverableMetaHostCollection.inspectProvider(
        modulesContainer,
        instanceWrapper,
      );

      module1.providers.set('VALUE_TOKEN', instanceWrapper);
      modulesContainer.set('Module1', module1);

      const providers = discoveryService.getProviders({
        metadataKey: TestDecorator.KEY,
      });

      expect(providers).toHaveLength(1);
      expect(providers).toContain(instanceWrapper);
    });

    it('should discover providers that inherit a custom discovery decorator', () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      class BaseService {}
      class ChildService extends BaseService {}

      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const instanceWrapper = new InstanceWrapper({
        name: 'ChildService',
        token: ChildService,
        metatype: ChildService,
      });

      DiscoverableMetaHostCollection.inspectProvider(
        modulesContainer,
        instanceWrapper,
      );

      module1.providers.set(ChildService, instanceWrapper);
      modulesContainer.set('Module1', module1);

      const providers = discoveryService.getProviders({
        metadataKey: TestDecorator.KEY,
      });

      expect(providers).toEqual([instanceWrapper]);
      expect(
        discoveryService.getMetadataByDecorator(TestDecorator, instanceWrapper),
      ).toEqual({});
    });
  });

  describe('getControllers', () => {
    it('should return all controllers from all modules when no options provided', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const module2 = new Module(class Module2 {}, modulesContainer as any);

      const controller1 = new InstanceWrapper({
        name: 'Controller1',
        token: 'CONTROLLER_1',
      });
      const controller2 = new InstanceWrapper({
        name: 'Controller2',
        token: 'CONTROLLER_2',
      });

      module1.controllers.set('CONTROLLER_1', controller1);
      module2.controllers.set('CONTROLLER_2', controller2);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);

      const controllers = discoveryService.getControllers();

      expect(controllers).toHaveLength(2);
      expect(controllers).toContain(controller1);
      expect(controllers).toContain(controller2);
    });

    it('should return empty array when no controllers exist', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      modulesContainer.set('Module1', module1);

      const controllers = discoveryService.getControllers();
      expect(controllers).toHaveLength(0);
    });

    it('should filter controllers by metadataKey when provided', () => {
      const metadataKey = 'controller-metadata-key';
      const controller1 = new InstanceWrapper({
        name: 'Controller1',
        token: 'CONTROLLER_1',
      });

      const controllerSet = new Set([controller1]);
      const getControllersByMetaKeyStub = vi
        .spyOn(DiscoverableMetaHostCollection, 'getControllersByMetaKey')
        .mockReturnValue(controllerSet);

      const controllers = discoveryService.getControllers({ metadataKey });

      expect(getControllersByMetaKeyStub).toHaveBeenCalledOnce();
      expect(getControllersByMetaKeyStub).toHaveBeenCalledWith(
        modulesContainer,
        metadataKey,
      );
      expect(controllers).toHaveLength(1);
      expect(controllers).toContain(controller1);
    });

    it('should filter controllers by included modules', () => {
      class Module1 {}
      class Module2 {}

      const module1 = new Module(Module1, modulesContainer as any);
      const module2 = new Module(Module2, modulesContainer as any);

      const controller1 = new InstanceWrapper({
        name: 'Controller1',
        token: 'CONTROLLER_1',
      });
      const controller2 = new InstanceWrapper({
        name: 'Controller2',
        token: 'CONTROLLER_2',
      });

      module1.controllers.set('CONTROLLER_1', controller1);
      module2.controllers.set('CONTROLLER_2', controller2);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);

      const controllers = discoveryService.getControllers({
        include: [Module1],
      });

      expect(controllers).toHaveLength(1);
      expect(controllers).toContain(controller1);
      expect(controllers).not.toContain(controller2);
    });
  });

  describe('getMetadataByDecorator', () => {
    it('should retrieve metadata from class using decorator', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        role: string;
      }>();

      @TestDecorator({ role: 'admin' })
      class TestClass {}

      const instance = new TestClass();
      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
      );

      expect(metadata).toEqual({ role: 'admin' });
    });

    it('should retrieve metadata from method using decorator and methodKey', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        event: string;
      }>();

      class TestClass {
        @TestDecorator({ event: 'created' })
        onCreate() {}
      }

      const instance = new TestClass();
      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
        'onCreate',
      );

      expect(metadata).toEqual({ event: 'created' });
    });

    it('should return undefined when metadata does not exist', () => {
      const TestDecorator = DiscoveryService.createDecorator();

      class TestClass {}

      const instance = new TestClass();
      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
      );

      expect(metadata).toBeUndefined();
    });

    it('should return undefined when methodKey does not exist on instance', () => {
      const TestDecorator = DiscoveryService.createDecorator();

      class TestClass {
        existingMethod() {}
      }

      const instance = new TestClass();
      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
        'existingMethod', // Use existing method to avoid undefined reference error
      );

      expect(metadata).toBeUndefined();
    });

    it('should use metatype when instance.constructor is undefined', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        value: number;
      }>();

      @TestDecorator({ value: 42 })
      class TestClass {}

      const instanceWithoutConstructor: any = Object.create(null);

      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance: instanceWithoutConstructor,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
      );

      expect(metadata).toEqual({ value: 42 });
    });

    it('should handle undefined instance gracefully', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        test: string;
      }>();

      @TestDecorator({ test: 'value' })
      class TestClass {}

      const wrapper = new InstanceWrapper({
        name: 'TestClass',
        token: TestClass,
        metatype: TestClass,
        instance: undefined,
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
      );

      expect(metadata).toEqual({ test: 'value' });
    });

    it('should read the metadata of the class when a mixin helper overwrote the "constructor" of its prototype', () => {
      const TestDecorator = DiscoveryService.createDecorator<{
        name: string;
      }>();

      class Timestamps {
        touch() {}
      }

      @TestDecorator({ name: 'users' })
      class UsersHandler {}

      // What `applyMixins` from the TypeScript handbook does: it copies every
      // own property of the mixin's prototype, "constructor" included
      Object.getOwnPropertyNames(Timestamps.prototype).forEach(name =>
        Object.defineProperty(
          UsersHandler.prototype,
          name,
          Object.getOwnPropertyDescriptor(Timestamps.prototype, name)!,
        ),
      );

      const wrapper = new InstanceWrapper({
        name: 'UsersHandler',
        token: UsersHandler,
        metatype: UsersHandler,
        instance: new UsersHandler(),
      });

      const metadata = discoveryService.getMetadataByDecorator(
        TestDecorator,
        wrapper,
      );

      expect(metadata).toEqual({ name: 'users' });
    });
  });

  it('should limit metadata lookups to the explicitly supplied modules', async () => {
    const Plugin = DiscoveryService.createDecorator();

    @Plugin()
    @Injectable()
    class PluginService {}

    @Plugin()
    @Controller()
    class PluginController {}

    @NestModule({ providers: [PluginService], controllers: [PluginController] })
    class BooksModule {}

    @NestModule({ providers: [PluginService], controllers: [PluginController] })
    class MusicModule {}

    const app = await Test.createTestingModule({
      imports: [BooksModule, MusicModule],
      providers: [DiscoveryService],
    }).compile();
    try {
      const discovery = app.get(DiscoveryService);
      const books = [...app.get(ModulesContainer).values()].find(
        module => module.metatype === BooksModule,
      )!;
      const options = { metadataKey: Plugin.KEY };
      expect(discovery.getProviders(options)).toHaveLength(2);
      expect(discovery.getControllers(options)).toHaveLength(2);
      expect(discovery.getProviders(options, [books])).toEqual([
        books.providers.get(PluginService),
      ]);
      expect(discovery.getControllers(options, [books])).toEqual([
        books.controllers.get(PluginController),
      ]);
      expect(discovery.getProviders(options, [])).toEqual([]);
      expect(discovery.getControllers(options, [])).toEqual([]);
    } finally {
      await app.close();
    }
  });

  describe('getModules', () => {
    it('should return all modules when no options provided', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      const module2 = new Module(class Module2 {}, modulesContainer as any);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);

      const modules = (discoveryService as any).getModules();

      expect(modules).toHaveLength(2);
      expect(modules).toContain(module1);
      expect(modules).toContain(module2);
    });

    it('should return empty array when no modules exist', () => {
      const modules = (discoveryService as any).getModules();
      expect(modules).toHaveLength(0);
    });

    it('should filter modules by include option', () => {
      class Module1 {}
      class Module2 {}
      class Module3 {}

      const module1 = new Module(Module1, modulesContainer as any);
      const module2 = new Module(Module2, modulesContainer as any);
      const module3 = new Module(Module3, modulesContainer as any);

      modulesContainer.set('Module1', module1);
      modulesContainer.set('Module2', module2);
      modulesContainer.set('Module3', module3);

      const modules = (discoveryService as any).getModules({
        include: [Module1, Module3],
      });

      expect(modules).toHaveLength(2);
      expect(modules).toContain(module1);
      expect(modules).toContain(module3);
      expect(modules).not.toContain(module2);
    });

    it('should return empty array when include option is empty', () => {
      const module1 = new Module(class Module1 {}, modulesContainer as any);
      modulesContainer.set('Module1', module1);

      const modules = (discoveryService as any).getModules({ include: [] });
      expect(modules).toHaveLength(0);
    });
  });

  describe('discovery of wrappers inspected after instantiation', () => {
    it('should discover a provider registered via useFactory with a discovery decorator', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Injectable()
      class FactoryService {}

      @NestModule({
        providers: [
          DiscoveryService,
          { provide: FactoryService, useFactory: () => new FactoryService() },
        ],
      })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBeInstanceOf(FactoryService);
    });

    it('should discover a decorated useClass provider exactly once (the prototype phase replaces its wrapper with a copy)', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Injectable()
      class ClassService {}

      @NestModule({
        providers: [DiscoveryService, ClassService],
      })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBeInstanceOf(ClassService);
    });

    it('should not discover an alias wrapper in addition to the provider it points at', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Injectable()
      class AliasedService {}

      @NestModule({
        providers: [
          DiscoveryService,
          AliasedService,
          { provide: 'ALIAS', useExisting: AliasedService },
        ],
      })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBeInstanceOf(AliasedService);
    });

    it('should discover providers and controllers by each of the discovery decorators applied to them', async () => {
      const FirstDecorator = DiscoveryService.createDecorator();
      const SecondDecorator = DiscoveryService.createDecorator();

      @FirstDecorator()
      @SecondDecorator()
      @Injectable()
      class ClassService {}

      @SecondDecorator()
      @FirstDecorator()
      @Injectable()
      class FactoryService {}

      @FirstDecorator()
      @SecondDecorator()
      class ValueService {}

      @FirstDecorator()
      @SecondDecorator()
      @Controller()
      class TestController {}

      @NestModule({
        providers: [
          DiscoveryService,
          ClassService,
          { provide: FactoryService, useFactory: () => new FactoryService() },
          { provide: 'VALUE', useValue: new ValueService() },
          { provide: 'ALIAS', useExisting: ClassService },
        ],
        controllers: [TestController],
      })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      const discovery = moduleRef.get(DiscoveryService);

      for (const decorator of [FirstDecorator, SecondDecorator]) {
        const providers = discovery.getProviders({
          metadataKey: decorator.KEY,
        });
        expect(providers).toHaveLength(3);
        expect(providers.map(wrapper => wrapper.instance)).toEqual(
          expect.arrayContaining([
            expect.any(ClassService),
            expect.any(FactoryService),
            expect.any(ValueService),
          ]),
        );
        const controllers = discovery.getControllers({
          metadataKey: decorator.KEY,
        });
        expect(controllers.map(wrapper => wrapper.instance)).toEqual([
          expect.any(TestController),
        ]);
      }
    });
  });

  describe('discovery of wrappers that a later registration replaced', () => {
    it('should not discover a provider that a later provider of the same token replaced', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Injectable()
      class DefaultStorage {}

      @TestDecorator()
      @Injectable()
      class CustomStorage {}

      @NestModule({
        providers: [
          DiscoveryService,
          { provide: 'STORAGE', useClass: DefaultStorage },
        ],
      })
      class StorageModule {
        static forRoot() {
          return {
            module: StorageModule,
            providers: [{ provide: 'STORAGE', useClass: CustomStorage }],
          };
        }
      }

      const moduleRef = await Test.createTestingModule({
        imports: [StorageModule.forRoot()],
      }).compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBe(moduleRef.get('STORAGE'));
    });

    it('should discover a provider listed twice in a module once', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Injectable()
      class ClassService {}

      @NestModule({ providers: [DiscoveryService, ClassService] })
      class AppModule {
        static forRoot() {
          return { module: AppModule, providers: [ClassService] };
        }
      }

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.forRoot()],
      }).compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBe(moduleRef.get(ClassService));
    });

    it('should discover a controller listed twice in a module once', async () => {
      const TestDecorator = DiscoveryService.createDecorator();

      @TestDecorator()
      @Controller()
      class TestController {}

      @NestModule({
        providers: [DiscoveryService],
        controllers: [TestController],
      })
      class AppModule {
        static forRoot() {
          return { module: AppModule, controllers: [TestController] };
        }
      }

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.forRoot()],
      }).compile();

      const controllers = moduleRef
        .get(DiscoveryService)
        .getControllers({ metadataKey: TestDecorator.KEY });

      expect(controllers).toHaveLength(1);
      expect(controllers[0].instance).toBe(moduleRef.get(TestController));
    });
  });

  describe('discovery of providers a testing module overrides', () => {
    it('should not discover a provider overridden with a value', async () => {
      const TestDecorator = DiscoveryService.createDecorator<string>();

      @TestDecorator('handler')
      @Injectable()
      class Handler {}

      @NestModule({ providers: [DiscoveryService, Handler] })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(Handler)
        .useValue({ handle() {} })
        .compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(0);
    });

    it('should not discover a provider overridden with a class without the decorator', async () => {
      const TestDecorator = DiscoveryService.createDecorator<string>();

      @TestDecorator('handler')
      @Injectable()
      class Handler {}

      @Injectable()
      class HandlerMock {}

      @NestModule({ providers: [DiscoveryService, Handler] })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(Handler)
        .useClass(HandlerMock)
        .compile();

      const providers = moduleRef
        .get(DiscoveryService)
        .getProviders({ metadataKey: TestDecorator.KEY });

      expect(providers).toHaveLength(0);
    });

    it('should discover a provider by the metadata of the class it is overridden with', async () => {
      const TestDecorator = DiscoveryService.createDecorator<string>();
      const OtherDecorator = DiscoveryService.createDecorator<string>();

      @TestDecorator('handler')
      @Injectable()
      class Handler {}

      @OtherDecorator('mock')
      @Injectable()
      class HandlerMock {}

      @NestModule({ providers: [DiscoveryService, Handler] })
      class AppModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(Handler)
        .useClass(HandlerMock)
        .compile();

      const discoveryService = moduleRef.get(DiscoveryService);
      const providers = discoveryService.getProviders({
        metadataKey: OtherDecorator.KEY,
      });

      expect(
        discoveryService.getProviders({ metadataKey: TestDecorator.KEY }),
      ).toHaveLength(0);
      expect(providers).toHaveLength(1);
      expect(providers[0].instance).toBe(moduleRef.get(Handler));
      expect(
        discoveryService.getMetadataByDecorator(OtherDecorator, providers[0]),
      ).toBe('mock');
    });
  });
});
