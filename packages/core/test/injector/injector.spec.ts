import {
  Logger,
  mixin,
  Optional,
  Scope,
  SetMetadata,
  type Type,
} from '@nestjs/common';
import type { MockInstance } from 'vitest';
import {
  ENTRY_PROVIDER_WATERMARK,
  PARAMTYPES_METADATA,
  PROPERTY_DEPS_METADATA,
} from '@nestjs/common/constants.js';
import { Inject } from '../../../common/decorators/core/inject.decorator.js';
import { Injectable } from '../../../common/decorators/core/injectable.decorator.js';
import { CircularDependencyException } from '../../errors/exceptions/circular-dependency.exception.js';
import { UndefinedDependencyException } from '../../errors/exceptions/undefined-dependency.exception.js';
import { STATIC_CONTEXT } from '../../injector/constants.js';
import { NestContainer } from '../../injector/container.js';
import { Injector, PropertyDependency } from '../../injector/injector.js';
import {
  ContextId,
  InstancePerContext,
  InstanceWrapper,
} from '../../injector/instance-wrapper.js';
import { Module } from '../../injector/module.js';
import { SettlementSignal } from '../../injector/settlement-signal.js';
import { REQUEST } from '../../router/request/request-constants.js';
import { requestProvider } from '../../router/request/request-providers.js';

describe('Injector', () => {
  let injector: Injector;

  beforeEach(() => {
    injector = new Injector();
  });

  describe('loadInstance', () => {
    @Injectable()
    class DependencyOne {}

    @Injectable()
    class DependencyTwo {}

    @Injectable()
    class MainTest {
      @Inject(DependencyOne) property: DependencyOne;

      constructor(
        public one: DependencyOne,
        @Inject(DependencyTwo) public two: DependencyTwo,
      ) {}
    }

    let moduleDeps: Module;
    let mainTest, depOne, depTwo;

    beforeEach(() => {
      moduleDeps = new Module(DependencyTwo, new NestContainer());
      mainTest = new InstanceWrapper({
        name: 'MainTest',
        token: 'MainTest',
        metatype: MainTest,
        instance: Object.create(MainTest.prototype),
        isResolved: false,
      });
      depOne = new InstanceWrapper({
        name: DependencyOne,
        token: DependencyOne,
        metatype: DependencyOne,
        instance: Object.create(DependencyOne.prototype),
        isResolved: false,
      });
      depTwo = new InstanceWrapper({
        name: DependencyTwo,
        token: DependencyTwo,
        metatype: DependencyTwo,
        instance: Object.create(DependencyTwo.prototype),
        isResolved: false,
      });
      moduleDeps.providers.set('MainTest', mainTest);
      moduleDeps.providers.set(DependencyOne, depOne);
      moduleDeps.providers.set(DependencyTwo, depTwo);
      moduleDeps.providers.set('MainTestResolved', {
        ...mainTest,
        isResolved: true,
      });
    });

    it('should create an instance of component with proper dependencies', async () => {
      await injector.loadInstance(mainTest, moduleDeps.providers, moduleDeps);
      const { instance } = moduleDeps.providers.get(
        'MainTest',
      ) as InstanceWrapper<MainTest>;

      expect(instance.one).toBeInstanceOf(DependencyOne);
      expect(instance.two).toBeInstanceOf(DependencyTwo);
      expect(instance).toBeInstanceOf(MainTest);
    });

    it('should set "isResolved" property to true after instance initialization', async () => {
      await injector.loadInstance(mainTest, moduleDeps.providers, moduleDeps);
      const { isResolved } = (
        moduleDeps.providers.get('MainTest') as InstanceWrapper<MainTest>
      ).getInstanceByContextId(STATIC_CONTEXT);
      expect(isResolved).toBe(true);
    });

    it('should set the hierarchy level above the property dependencies', async () => {
      @Injectable()
      class PropertyHost {
        @Inject(DependencyOne) property: DependencyOne;
      }
      const host = new InstanceWrapper({
        name: 'PropertyHost',
        token: 'PropertyHost',
        metatype: PropertyHost,
        instance: Object.create(PropertyHost.prototype),
        isResolved: false,
      });
      moduleDeps.providers.set('PropertyHost', host);

      await injector.loadInstance(host, moduleDeps.providers, moduleDeps);

      expect(depOne.hierarchyLevel).toBe(1);
      expect(host.hierarchyLevel).toBe(2);
    });

    it('should throw RuntimeException when type is not stored in collection', async () => {
      await expect(
        injector.loadInstance({} as any, moduleDeps.providers, moduleDeps),
      ).rejects.toBeDefined();
    });

    it('should await done$ when "isPending"', async () => {
      const wrapper = new InstanceWrapper({
        name: 'MainTest',
        metatype: MainTest,
        instance: Object.create(MainTest.prototype),
        isResolved: false,
      });
      const host = wrapper.getInstanceByContextId(STATIC_CONTEXT);
      host.donePromise = Promise.resolve();
      host.isPending = true;

      await expect(
        injector.loadInstance(wrapper, moduleDeps.providers, moduleDeps),
      ).resolves.not.toThrow();
    });

    it('should await done$ when "isPending" and rethrow an exception (if thrown)', async () => {
      const error = new Error('Test error');
      const wrapper = new InstanceWrapper({
        name: 'MainTest',
        metatype: MainTest,
        instance: Object.create(MainTest.prototype),
        isResolved: false,
      });
      const host = wrapper.getInstanceByContextId(STATIC_CONTEXT);
      host.donePromise = Promise.resolve(error);
      host.isPending = true;

      await expect(
        injector.loadInstance(wrapper, moduleDeps.providers, moduleDeps),
      ).rejects.toThrow(error);
    });

    it('should return undefined when metatype is resolved', async () => {
      const result = await injector.loadInstance(
        new InstanceWrapper({
          name: 'MainTestResolved',
          metatype: MainTest,
          instance: Object.create(MainTest.prototype),
          isResolved: true,
        }),
        moduleDeps.providers,
        moduleDeps,
      );
      expect(result).toBeUndefined();
    });

    describe('when "isPending" and the wrapper is also loaded for another context', () => {
      let wrapper: InstanceWrapper;
      let host: InstancePerContext<unknown>;
      const inquirer = new InstanceWrapper({ name: 'Inquirer' });

      beforeEach(() => {
        wrapper = new InstanceWrapper({
          name: 'MainTest',
          metatype: MainTest,
          instance: Object.create(MainTest.prototype),
          isResolved: false,
        });
        host = wrapper.getInstanceByContextId(STATIC_CONTEXT);
        host.donePromise = Promise.resolve();
        host.isPending = true;
        host.settlementSignal = new SettlementSignal();
        // the signal of its latest load, for another context
        wrapper.settlementSignal = new SettlementSignal();
      });

      it('should not throw when only the load for the other context waits on the inquirer', async () => {
        wrapper.settlementSignal!.insertRef(inquirer);

        await expect(
          injector.loadInstance(wrapper, moduleDeps.providers, moduleDeps, {
            contextId: STATIC_CONTEXT,
            inquirer,
          }),
        ).resolves.toBeUndefined();
      });

      it('should throw when the pending load waits on the inquirer', async () => {
        host.settlementSignal!.insertRef(inquirer);

        await expect(
          injector.loadInstance(wrapper, moduleDeps.providers, moduleDeps, {
            contextId: STATIC_CONTEXT,
            inquirer,
          }),
        ).rejects.toBeInstanceOf(CircularDependencyException);
      });
    });

    describe('when the context id strategy keeps the instance in a durable context', () => {
      type TenantPayload = { tenantId: string };
      type TenantRequest = TenantPayload & { user: string };

      @Injectable({ scope: Scope.TRANSIENT })
      class TenantLogger {
        constructor(@Inject(REQUEST) public tenant: TenantPayload) {}
      }

      @Injectable({ scope: Scope.REQUEST, durable: true })
      class TenantStats {
        @Inject(REQUEST) tenantProperty: TenantPayload;

        constructor(
          @Inject(REQUEST) public tenant: TenantPayload,
          public logger: TenantLogger,
        ) {}
      }

      @Injectable({ scope: Scope.REQUEST })
      class CurrentUser {
        @Inject(REQUEST) requestProperty: TenantRequest;

        constructor(@Inject(REQUEST) public request: TenantRequest) {}
      }

      let moduleRef: Module;
      let tenants: Map<string, ContextId>;

      // the context of an entry point that is not durable: it registers the request
      const createContextId = (request: TenantRequest, payload?: unknown) => {
        if (!tenants.has(request.tenantId)) {
          tenants.set(request.tenantId, { id: Math.random() });
        }
        const contextId: ContextId = {
          id: Math.random(),
          payload,
          getParent: ({ isTreeDurable }) =>
            isTreeDurable ? tenants.get(request.tenantId)! : contextId,
        };
        moduleRef.providers.get(REQUEST)!.setInstanceByContextId(contextId, {
          instance: request,
          isResolved: true,
        });
        return contextId;
      };

      const load = async <T>(type: Type<T>, contextId: ContextId) => {
        const wrapper = moduleRef.providers.get(type)!;
        await injector.loadInstance(wrapper, moduleRef.providers, moduleRef, {
          contextId,
        });
        const hostContextId = contextId.getParent!({
          token: type,
          isTreeDurable: wrapper.isDependencyTreeDurable(),
        });
        return wrapper.getInstanceByContextId(hostContextId).instance as T;
      };

      beforeEach(() => {
        tenants = new Map();
        moduleRef = new Module(class TestModule {}, new NestContainer());
        moduleRef.addProvider(requestProvider);
        moduleRef.addProvider(TenantLogger);
        moduleRef.addProvider(TenantStats);
        moduleRef.addProvider(CurrentUser);
      });

      it('should inject the payload of the strategy as "REQUEST", not the request', async () => {
        // the dependencies of the second tenant are loaded from the cached metadata
        for (const tenantId of ['acme', 'globex']) {
          const payload = { tenantId };
          const contextId = createContextId(
            { tenantId, user: 'alice' },
            payload,
          );
          const stats = await load(TenantStats, contextId);

          expect(stats.tenant).toBe(payload);
          expect(stats.tenantProperty).toBe(payload);
          expect(stats.logger.tenant).toBe(payload);
        }
      });

      it('should inject what is registered as "REQUEST" when the strategy has no payload', async () => {
        for (const tenantId of ['acme', 'globex']) {
          const request = { tenantId, user: 'alice' };
          const contextId = createContextId(request);
          const stats = await load(TenantStats, contextId);

          expect(stats.tenant).toBe(request);
          expect(stats.tenantProperty).toBe(request);
          expect(stats.logger.tenant).toBe(request);
        }
      });

      it('should keep injecting the request into the instances of its own context', async () => {
        for (const user of ['alice', 'bob']) {
          const request = { tenantId: 'acme', user };
          const contextId = createContextId(request, { tenantId: 'acme' });
          const currentUser = await load(CurrentUser, contextId);

          expect(currentUser.request).toBe(request);
          expect(currentUser.requestProperty).toBe(request);
        }
      });

      describe('when the strategy supplies no payload', () => {
        let warn: MockInstance;

        beforeEach(() => {
          warn = vi
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => {});
        });

        afterEach(() => {
          warn.mockRestore();
        });

        it('should warn that the durable instance keeps the request of one caller', async () => {
          await load(
            TenantStats,
            createContextId({ tenantId: 'acme', user: 'alice' }),
          );

          expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining(
              'TenantStats is durable and injects "REQUEST"',
            ),
          );
        });

        it('should warn once per durable host', async () => {
          for (const tenantId of ['acme', 'globex']) {
            await load(
              TenantStats,
              createContextId({ tenantId, user: 'alice' }),
            );
          }

          expect(warn).toHaveBeenCalledOnce();
        });

        it('should warn once per durable host across injectors', async () => {
          // the application, each `ModuleRef`, microservices and gateways
          // have their own injector, and the host is resolved by whichever
          // one the caller went through
          const injectors = [injector, new Injector()];
          const wrapper = moduleRef.providers.get(TenantStats)!;

          for (const [index, tenantId] of ['acme', 'globex'].entries()) {
            await injectors[index].loadInstance(
              wrapper,
              moduleRef.providers,
              moduleRef,
              { contextId: createContextId({ tenantId, user: 'alice' }) },
            );
          }

          expect(warn).toHaveBeenCalledOnce();
        });

        it('should not warn about an instance of the context being resolved', async () => {
          await load(
            CurrentUser,
            createContextId({ tenantId: 'acme', user: 'alice' }),
          );

          expect(warn).not.toHaveBeenCalled();
        });

        it('should not warn when the strategy supplies a payload', async () => {
          const request = { tenantId: 'acme', user: 'alice' };
          await load(
            TenantStats,
            createContextId(request, { tenantId: 'acme' }),
          );

          expect(warn).not.toHaveBeenCalled();
        });
      });

      describe('when a class not built at bootstrap injects a property', () => {
        @Injectable()
        class TenantReport {
          @Inject(CurrentUser) currentUser: CurrentUser;

          constructor(public stats: TenantStats) {}
        }

        beforeEach(() => {
          moduleRef.addProvider(TenantReport);
        });

        it('should record the property at bootstrap', async () => {
          const wrapper = moduleRef.providers.get(TenantReport)!;
          await injector.loadInstance(wrapper, moduleRef.providers, moduleRef);

          expect(wrapper.getPropertiesMetadata()).toEqual([
            expect.objectContaining({ key: 'currentUser' }),
          ]);
          expect(wrapper.isDependencyTreeDurable()).toBe(false);
        });

        it('should build it in the context of each of the first overlapping requests', async () => {
          const wrapper = moduleRef.providers.get(TenantReport)!;
          await injector.loadInstance(wrapper, moduleRef.providers, moduleRef);

          const users = ['alice', 'bob'];
          const reports = await Promise.all(
            users.map(user =>
              load(
                TenantReport,
                createContextId(
                  { tenantId: 'acme', user },
                  { tenantId: 'acme' },
                ),
              ),
            ),
          );

          expect(reports[0]).not.toBe(reports[1]);
          reports.forEach((report, index) => {
            expect(report.stats).toBe(reports[0].stats);
            expect(report.currentUser.request.user).toBe(users[index]);
          });
        });

        it('should not fail at bootstrap when the property cannot be found', async () => {
          @Injectable()
          class BrokenReport {
            @Inject('MISSING') missing: unknown;

            constructor(public stats: TenantStats) {}
          }
          moduleRef.addProvider(BrokenReport);
          const wrapper = moduleRef.providers.get(BrokenReport)!;

          await expect(
            injector.loadInstance(wrapper, moduleRef.providers, moduleRef),
          ).resolves.toBeUndefined();
        });
      });
    });
  });

  describe('loadPrototype', () => {
    @Injectable()
    class Test {}

    let moduleDeps: Module;
    let test;

    beforeEach(() => {
      moduleDeps = new Module(Test, new NestContainer());
      test = new InstanceWrapper({
        name: 'Test',
        token: 'Test',
        metatype: Test,
        instance: null,
        isResolved: false,
      });
      moduleDeps.providers.set('Test', test);
    });

    it('should create prototype of instance', () => {
      injector.loadPrototype(test, moduleDeps.providers);
      expect(moduleDeps.providers.get('Test')!.instance).toEqual(
        Object.create(Test.prototype),
      );
    });

    it('should keep the wrapper in the collection', () => {
      injector.loadPrototype(test, moduleDeps.providers);
      expect(moduleDeps.providers.get('Test')).toBe(test);
    });

    it('should return undefined when collection is nil', () => {
      const result = injector.loadPrototype(test, null!);
      expect(result).toBeUndefined();
    });

    it('should return undefined when target isResolved', () => {
      const collection = {
        get: () => ({
          getInstanceByContextId: () => ({ isResolved: true }),
          createPrototype: () => {},
        }),
      };
      const result = injector.loadPrototype(test, collection as any);
      expect(result).toBeUndefined();
    });

    it('should return undefined when "inject" is not nil', () => {
      const collection = {
        get: () => new InstanceWrapper({ inject: [] }),
      };
      const result = injector.loadPrototype(test, collection as any);
      expect(result).toBeUndefined();
    });
  });

  describe('resolveSingleParam', () => {
    it('should throw "RuntimeException" when param is undefined', async () => {
      await expect(
        injector.resolveSingleParam(
          null!,
          undefined!,
          { index: 0, dependencies: [] },
          null!,
        ),
      ).rejects.toBeDefined();
    });
  });

  describe('resolveConstructorParams', () => {
    it('should fall back to resolving each param when ctor metadata is sparse', async () => {
      const wrapper = new InstanceWrapper();
      const metadata = [new InstanceWrapper()];
      metadata.length = 2;

      const getCtorMetadataSpy = vi
        .spyOn(wrapper, 'getCtorMetadata')
        .mockReturnValue(metadata);
      const loadCtorMetadataSpy = vi.spyOn(injector, 'loadCtorMetadata');
      await injector
        .resolveConstructorParams(
          wrapper,
          null!,
          ['Provider1', 'Provider2'],
          () => {},
          { contextId: { id: 2 } },
        )
        .catch(() => {});

      expect(loadCtorMetadataSpy).not.toHaveBeenCalled();

      getCtorMetadataSpy.mockRestore();
      loadCtorMetadataSpy.mockRestore();
    });

    it(
      'should reject instead of hanging when a factory provider inject array is sparse',
      { timeout: 500 },
      async () => {
        const inject: unknown[] = [];
        inject[0] = 'A';
        inject[2] = 'C';

        const container = new NestContainer();
        const { moduleRef } = (await container.addModule(
          class TestModule {},
          [],
        ))!;
        moduleRef.addProvider({ provide: 'A', useValue: 'a' });
        moduleRef.addProvider({ provide: 'C', useValue: 'c' });

        const wrapper = new InstanceWrapper({
          name: 'X',
          inject: inject as any,
        });

        await expect(
          injector.resolveConstructorParams(
            wrapper,
            moduleRef,
            inject as any,
            () => {},
          ),
        ).rejects.toThrow(UndefinedDependencyException);
      },
    );
  });

  describe('getClassDependencies', () => {
    class Dependency {}

    let warn: MockInstance;

    beforeEach(() => {
      warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warn.mockRestore();
    });

    const dependenciesOf = (metatype: Type<any>) =>
      injector.getClassDependencies(
        new InstanceWrapper({ name: metatype.name, metatype }),
      );

    // Applied by hand, as a compiler that doesn't emit decorator metadata would
    // leave these classes: the specs themselves are compiled with it.
    const withoutMetadata = (
      metatype: Type<any>,
      ...parameterDecorators: ParameterDecorator[]
    ) => {
      parameterDecorators.forEach((decorator, index) =>
        decorator(metatype, undefined, index),
      );
      Injectable()(metatype);
      return metatype;
    };

    describe('when a decorated class has no decorator metadata', () => {
      it('should warn about a dependency nothing names', () => {
        class Target {
          constructor(public dependency: Dependency) {}
        }
        withoutMetadata(Target);

        expect(dependenciesOf(Target)[0]).toEqual([]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(/The Target .* argument at index \[0\]/),
        );
      });

      it('should warn once per class', () => {
        class Target {
          constructor(public dependency: Dependency) {}
        }
        withoutMetadata(Target);

        dependenciesOf(Target);
        dependenciesOf(Target);

        expect(warn).toHaveBeenCalledOnce();
      });

      it('should name the first parameter that @Inject() does not cover', () => {
        class Target {
          constructor(
            public first: Dependency,
            public second: Dependency,
          ) {}
        }
        withoutMetadata(Target, Inject(Dependency));

        dependenciesOf(Target);

        expect(warn).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining('index [1]'),
        );
      });

      it('should not warn when @Inject() covers every parameter', () => {
        class Target {
          constructor(public dependency: Dependency) {}
        }
        withoutMetadata(Target, Inject(Dependency));

        expect(dependenciesOf(Target)[0]).toEqual([Dependency]);
        expect(warn).not.toHaveBeenCalled();
      });

      it('should not warn about an @Optional() parameter', () => {
        class Target {
          constructor(public dependency?: Dependency) {}
        }
        withoutMetadata(Target, Optional());

        dependenciesOf(Target);

        expect(warn).not.toHaveBeenCalled();
      });

      it('should not warn about a parameter with a default value', () => {
        class Target {
          constructor(public dependency = new Dependency()) {}
        }
        withoutMetadata(Target);

        dependenciesOf(Target);

        expect(warn).not.toHaveBeenCalled();
      });

      it('should warn about a parameter the metadata of its parent class does not cover', () => {
        // The parent keeps the metadata its compiler emitted, like a class
        // from a library built with tsc
        @Injectable()
        class Parent {
          constructor(public dependency: Dependency) {}
        }
        class Target extends Parent {
          constructor(
            dependency: Dependency,
            public other: Dependency,
          ) {
            super(dependency);
          }
        }
        withoutMetadata(Target);

        expect(dependenciesOf(Target)[0]).toEqual([Dependency]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(/The Target .* argument at index \[1\]/),
        );
      });
    });

    it('should not warn about an undecorated class', () => {
      class Target {
        constructor(public dependency: Dependency) {}
      }

      dependenciesOf(Target);

      expect(warn).not.toHaveBeenCalled();
    });

    it('should not warn about an undecorated class whose parent is decorated', () => {
      @Injectable()
      class Parent {}
      class Target extends Parent {
        constructor(public dependency: Dependency) {
          super();
        }
      }

      dependenciesOf(Target);

      expect(warn).not.toHaveBeenCalled();
    });

    it('should not warn about an undecorated class passed to mixin()', () => {
      class Target {
        constructor(public options?: unknown) {}
      }

      dependenciesOf(mixin(Target));

      expect(warn).not.toHaveBeenCalled();
    });

    it('should read the parameter types of a class with decorator metadata', () => {
      @Injectable()
      class Target {
        constructor(public dependency: Dependency) {}
      }

      expect(dependenciesOf(Target)[0]).toEqual([Dependency]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('should not warn about a subclass with decorator metadata of its own', () => {
      @Injectable()
      class Parent {
        constructor(public dependency: Dependency) {}
      }
      @Injectable()
      class Target extends Parent {
        constructor(
          dependency: Dependency,
          public other: Dependency,
        ) {
          super(dependency);
        }
      }

      expect(dependenciesOf(Target)[0]).toEqual([Dependency, Dependency]);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('loadMiddleware', () => {
    let loadInstanceSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      loadInstanceSpy = vi.fn();
      injector.loadInstance = loadInstanceSpy;
    });

    it('should call "loadInstance" when instance is not resolved', async () => {
      const collection = {
        get: (...args) => ({}),
        set: (...args) => {},
      };

      await injector.loadMiddleware(
        { metatype: { name: '', prototype: {} } } as any,
        collection as any,
        null!,
      );
      expect(loadInstanceSpy).toHaveBeenCalled();
    });

    it('should not call "loadInstanceSpy" when instance is not resolved', async () => {
      const collection = {
        get: (...args) => ({
          instance: {},
        }),
        set: (...args) => {},
      };

      await injector.loadMiddleware(
        { metatype: { name: '' } } as any,
        collection as any,
        null!,
      );
      expect(loadInstanceSpy).not.toHaveBeenCalled();
    });
  });

  describe('loadController', () => {
    let loadInstance: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      loadInstance = vi.fn();
      injector.loadInstance = loadInstance;
    });

    it('should call "loadInstance" with expected arguments', async () => {
      const module = { controllers: [] };
      const wrapper = {
        test: 'test',
        getEnhancersMetadata: () => [],
        isDependencyTreeStatic: () => true,
      };

      await injector.loadController(wrapper as any, module as any);
      expect(loadInstance).toHaveBeenCalledWith(
        wrapper,
        module.controllers,
        module,
        expect.objectContaining({
          contextId: STATIC_CONTEXT,
          inquirer: wrapper,
        }),
      );
    });

    describe('enhancers of a static controller', () => {
      const createEnhancer = () =>
        new InstanceWrapper({
          host: new Module(class {}, new NestContainer()),
        });

      it('should load each enhancer in the static context with the controller as inquirer', async () => {
        const controller = new InstanceWrapper();
        const enhancer = createEnhancer();
        controller.addEnhancerMetadata(enhancer);

        await injector.loadController(
          controller,
          new Module(class {}, new NestContainer()),
        );

        expect(loadInstance).toHaveBeenCalledWith(
          enhancer,
          enhancer.host!.injectables,
          enhancer.host,
          expect.objectContaining({
            contextId: STATIC_CONTEXT,
            inquirer: controller,
          }),
        );
      });

      it('should not load the enhancers of a request scoped controller in the static context', async () => {
        const controller = new InstanceWrapper({ scope: Scope.REQUEST });
        controller.addEnhancerMetadata(createEnhancer());

        await injector.loadController(
          controller,
          new Module(class {}, new NestContainer()),
        );

        expect(loadInstance).toHaveBeenCalledOnce();
      });
    });
  });

  describe('loadInjectable', () => {
    let loadInstance: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      loadInstance = vi.fn();
      injector.loadInstance = loadInstance;
    });

    it('should call "loadInstance" with expected arguments', async () => {
      const module = { injectables: [] };
      const wrapper = { test: 'test' };

      await injector.loadInjectable(wrapper as any, module as any);
      expect(loadInstance).toHaveBeenCalledWith(
        wrapper,
        module.injectables,
        module,
        expect.objectContaining({
          contextId: STATIC_CONTEXT,
          inquirer: undefined,
        }),
      );
    });
  });

  describe('loadProvider', () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class TransientProvider {}

    it('should not eagerly load a top-level transient provider during snapshot bootstrap', async () => {
      const snapshotInjector = new Injector({
        preview: false,
        snapshot: true,
      });
      const loadInstance = vi.spyOn(snapshotInjector, 'loadInstance');
      const loadEnhancersPerContext = vi.spyOn(
        snapshotInjector,
        'loadEnhancersPerContext',
      );

      const wrapper = new InstanceWrapper({
        metatype: TransientProvider,
        instance: null,
        isResolved: false,
        scope: Scope.TRANSIENT,
      });
      const moduleRef = {
        providers: new Map([[TransientProvider, wrapper]]),
      } as any;

      await snapshotInjector.loadProvider(wrapper as any, moduleRef);

      expect(loadInstance).not.toHaveBeenCalled();
      expect(loadEnhancersPerContext).not.toHaveBeenCalled();
    });

    describe('enhancers of a static provider', () => {
      @SetMetadata(ENTRY_PROVIDER_WATERMARK, true)
      class EntryProvider {}

      class PlainProvider {}

      let moduleRef: Module;
      let loadInstance: ReturnType<typeof vi.fn>;

      const addEnhancer = (host: Type<unknown>, scope?: Scope) => {
        moduleRef.addProvider(host);

        const enhancer = new InstanceWrapper({ host: moduleRef, scope });
        moduleRef.providers.get(host)!.addEnhancerMetadata(enhancer);
        return enhancer;
      };

      beforeEach(() => {
        moduleRef = new Module(class {}, new NestContainer());
        loadInstance = vi.fn();
        injector.loadInstance = loadInstance;
      });

      it('should load each transient enhancer in the static context with the provider as inquirer', async () => {
        const enhancer = addEnhancer(EntryProvider, Scope.TRANSIENT);
        const provider = moduleRef.providers.get(EntryProvider)!;

        await injector.loadProvider(provider, moduleRef);

        expect(loadInstance).toHaveBeenCalledWith(
          enhancer,
          moduleRef.injectables,
          moduleRef,
          expect.objectContaining({
            contextId: STATIC_CONTEXT,
            inquirer: provider,
          }),
        );
      });

      it('should leave the default scoped enhancers to the injectables load', async () => {
        addEnhancer(EntryProvider);

        await injector.loadProvider(
          moduleRef.providers.get(EntryProvider)!,
          moduleRef,
        );

        expect(loadInstance).toHaveBeenCalledOnce();
      });

      it('should not wait for the enhancers when the provider is loaded as a dependency', async () => {
        addEnhancer(EntryProvider, Scope.TRANSIENT);

        await injector.loadProvider(
          moduleRef.providers.get(EntryProvider)!,
          moduleRef,
          { contextId: STATIC_CONTEXT, inquirer: new InstanceWrapper() },
        );

        expect(loadInstance).toHaveBeenCalledOnce();
      });

      it('should also load them for a provider that is not an entry provider (e.g., a gateway)', async () => {
        const enhancer = addEnhancer(PlainProvider, Scope.TRANSIENT);
        const provider = moduleRef.providers.get(PlainProvider)!;

        await injector.loadProvider(provider, moduleRef);

        expect(loadInstance).toHaveBeenCalledWith(
          enhancer,
          moduleRef.injectables,
          moduleRef,
          expect.objectContaining({
            contextId: STATIC_CONTEXT,
            inquirer: provider,
          }),
        );
      });
    });
  });

  describe('lookupComponent', () => {
    let lookupComponentInImports: ReturnType<typeof vi.fn>;
    const metatype = { name: 'test', metatype: { name: 'test' } };
    const wrapper = new InstanceWrapper({
      name: 'Test',
      metatype: metatype as any,
      instance: null,
      isResolved: false,
    });
    beforeEach(() => {
      lookupComponentInImports = vi.fn();
      (injector as any).lookupComponentInImports = lookupComponentInImports;
    });

    it('should return object from collection if exists', async () => {
      const instance = { test: 3 };
      const collection = {
        has: () => true,
        get: () => instance,
      };
      const result = await injector.lookupComponent(
        collection as any,
        null!,
        { name: metatype.name, index: 0, dependencies: [] },
        wrapper,
      );
      expect(result).toBe(instance);
    });

    it('should throw an exception if recursion happens', async () => {
      const name = 'RecursionService';
      const instance = { test: 3 };
      const collection = {
        has: () => true,
        get: () => instance,
      };
      const result = injector.lookupComponent(
        collection as any,
        null!,
        { name, index: 0, dependencies: [] },
        Object.assign(wrapper, {
          name,
        }),
      );
      await expect(result).rejects.toBeDefined();
    });

    it('should call "lookupComponentInImports" when object is not in collection', async () => {
      lookupComponentInImports.mockReturnValue({});
      const collection = {
        has: () => false,
      };
      await injector.lookupComponent(
        collection as any,
        null!,
        { name: metatype.name, index: 0, dependencies: [] },
        wrapper,
      );
      expect(lookupComponentInImports).toHaveBeenCalled();
    });

    it('should throw "UnknownDependenciesException" when instanceWrapper is null and "exports" collection does not contain token', async () => {
      lookupComponentInImports.mockReturnValue(null);
      const collection = {
        has: () => false,
      };
      const module = { exports: collection };
      await expect(
        injector.lookupComponent(
          collection as any,
          module as any,
          { name: metatype.name, index: 0, dependencies: [] },
          wrapper,
        ),
      ).rejects.toBeDefined();
    });

    it('should not throw "UnknownDependenciesException" instanceWrapper is not null', async () => {
      lookupComponentInImports.mockReturnValue({});
      const collection = {
        has: () => false,
      };
      const module = { exports: collection };
      await expect(
        injector.lookupComponent(
          collection as any,
          module as any,
          { name: metatype.name, index: 0, dependencies: [] },
          wrapper,
        ),
      ).resolves.not.toThrow();
    });
  });

  describe('lookupComponentInImports', () => {
    let loadProvider: ReturnType<typeof vi.fn>;
    const metatype = { name: 'test' };
    const module = {
      relatedModules: new Map(),
    };

    beforeEach(() => {
      loadProvider = vi.fn();
      (injector as any).loadProvider = loadProvider;
    });

    it('should return null when there is no related modules', async () => {
      const result = await injector.lookupComponentInImports(
        module as any,
        'testToken',
        new InstanceWrapper(),
      );
      expect(result).toBe(null);
    });

    it('should return null when related modules do not have appropriate component', async () => {
      let moduleFixture = {
        relatedModules: new Map([
          [
            'key',
            {
              providers: {
                has: () => false,
              },
              exports: {
                has: () => true,
              },
            },
          ],
        ] as any),
      };
      await expect(
        injector.lookupComponentInImports(
          moduleFixture as any,
          metatype as any,
          null!,
        ),
      ).resolves.toBe(null);

      moduleFixture = {
        relatedModules: new Map([
          [
            'key',
            {
              providers: {
                has: () => true,
              },
              exports: {
                has: () => false,
              },
            },
          ],
        ] as any),
      };
      await expect(
        injector.lookupComponentInImports(
          moduleFixture as any,
          metatype as any,
          null!,
        ),
      ).resolves.toBe(null);
    });

    const createImportModule = (
      id: string,
      token: string,
      isResolved: boolean,
    ) => {
      const providerWrapper = new InstanceWrapper({
        token,
        name: token,
        isResolved,
        instance: isResolved ? { id } : null,
      });
      return {
        id,
        metatype: { name: id },
        imports: new Set(),
        providers: new Map([[token, providerWrapper]]),
        exports: new Set([token]),
      };
    };

    it('should stop at the first direct export match when it is already resolved', async () => {
      const token = 'LoggerService';
      const featureModule = createImportModule('feature', token, true);
      const globalModule = createImportModule('global', token, false);
      const hostModule = {
        id: 'host',
        imports: new Set([featureModule, globalModule]),
        exports: new Set(),
        providers: new Map(),
      };
      const hostWrapper = new InstanceWrapper({
        token: 'CatController',
        name: 'CatController',
      });

      const result = await injector.lookupComponentInImports(
        hostModule as any,
        token,
        hostWrapper,
      );

      expect(result).to.eq(featureModule.providers.get(token));
    });

    it('should stop at the first direct export match when only the second is resolved', async () => {
      const token = 'LoggerService';
      const featureModule = createImportModule('feature', token, false);
      const globalModule = createImportModule('global', token, true);
      const hostModule = {
        id: 'host',
        imports: new Set([featureModule, globalModule]),
        exports: new Set(),
        providers: new Map(),
      };
      const hostWrapper = new InstanceWrapper({
        token: 'CatService',
        name: 'CatService',
      });

      const result = await injector.lookupComponentInImports(
        hostModule as any,
        token,
        hostWrapper,
      );

      expect(result).to.eq(featureModule.providers.get(token));
    });

    describe('when the provider is exported by a nested import', () => {
      const token = 'NestedToken';
      class ReExportingModule {}
      class ProvidingModule {}
      let provider: InstanceWrapper;
      let providingModule: any;
      let reExportingModule: any;

      beforeEach(() => {
        provider = new InstanceWrapper({
          name: token,
          instance: {},
          isResolved: true,
        });
        providingModule = {
          id: 'providing',
          metatype: ProvidingModule,
          imports: new Set(),
          providers: new Map([[token, provider]]),
          exports: new Set([token]),
        };
        reExportingModule = {
          id: 're-exporting',
          metatype: ReExportingModule,
          imports: new Set([undefined, providingModule]),
          providers: new Map(),
          exports: new Set([ProvidingModule]),
        };
      });

      it('should resolve it through the re-exporting module and record it as a constructor dependency', async () => {
        const host = new InstanceWrapper({ name: 'Host' });
        const addCtorMetadata = vi.spyOn(host, 'addCtorMetadata');
        const moduleRef = { imports: new Set([reExportingModule]) };

        const result = await injector.lookupComponentInImports(
          moduleRef as any,
          token,
          host,
          new Set(),
          undefined,
          0,
        );

        expect(result).toBe(provider);
        expect(host.getCtorMetadata()[0]).toBe(provider);
        expect(addCtorMetadata).toHaveBeenCalled();
        for (const call of addCtorMetadata.mock.calls) {
          expect(call).toEqual([0, provider]);
        }
      });

      it('should not traverse an import that the module does not export', async () => {
        reExportingModule.exports = new Set();
        const moduleRef = { imports: new Set([reExportingModule]) };

        const result = await injector.lookupComponentInImports(
          moduleRef as any,
          token,
          new InstanceWrapper({ name: 'Host' }),
          new Set(),
          undefined,
          0,
        );

        expect(result).toBe(null);
      });
    });
  });

  describe('resolveParamToken', () => {
    let forwardRef;
    let wrapper;
    let param;

    describe('when "forwardRef" property is not nil', () => {
      beforeEach(() => {
        forwardRef = 'test';
        wrapper = {};
        param = {
          forwardRef: () => forwardRef,
        };
      });
      it('return forwardRef() result', () => {
        expect(injector.resolveParamToken(wrapper, param)).toEqual(forwardRef);
      });
      it('set wrapper "forwardRef" property to true', () => {
        injector.resolveParamToken(wrapper, param);
        expect(wrapper.forwardRef).toBe(true);
      });
    });
    describe('when "forwardRef" property is nil', () => {
      beforeEach(() => {
        forwardRef = 'test';
        wrapper = {};
        param = {};
      });
      it('set wrapper "forwardRef" property to false', () => {
        injector.resolveParamToken(wrapper, param);
        expect(wrapper.forwardRef).toBeUndefined();
      });
      it('return param', () => {
        expect(injector.resolveParamToken(wrapper, param)).toEqual(param);
      });
    });
  });

  describe('resolveComponentWrapper', () => {
    class Target {}
    class Host {}

    const dependencyContext = { index: 0, dependencies: [] };
    let moduleRef: Module;
    let targetWrapper: InstanceWrapper;
    let hostWrapper: InstanceWrapper;

    beforeEach(() => {
      moduleRef = new Module(class TestModule {}, new NestContainer());
      moduleRef.addProvider(Target);
      moduleRef.addProvider(Host);
      moduleRef.addProvider({ provide: 'ALIAS', useExisting: Target });
      moduleRef.addProvider({
        provide: 'ALIAS_OF_ALIAS',
        useExisting: 'ALIAS',
      });

      targetWrapper = moduleRef.providers.get(Target)!;
      hostWrapper = moduleRef.providers.get(Host)!;
    });

    it('should return the provider registered under the token', async () => {
      const result = await injector.resolveComponentWrapper(
        moduleRef,
        Target,
        dependencyContext,
        hostWrapper,
        undefined,
        0,
      );

      expect(result).toBe(targetWrapper);
      expect(hostWrapper.getCtorMetadata()).toEqual([targetWrapper]);
    });

    it('should return the provider that an alias stands for', async () => {
      const result = await injector.resolveComponentWrapper(
        moduleRef,
        'ALIAS',
        dependencyContext,
        hostWrapper,
        undefined,
        0,
      );

      expect(result).toBe(targetWrapper);
      expect(hostWrapper.getCtorMetadata()).toEqual([targetWrapper]);
    });

    it('should return the provider that an alias of an alias stands for', async () => {
      const result = await injector.resolveComponentWrapper(
        moduleRef,
        'ALIAS_OF_ALIAS',
        dependencyContext,
        hostWrapper,
        undefined,
        'property',
      );

      expect(result).toBe(targetWrapper);
      expect(hostWrapper.getPropertiesMetadata()).toEqual([
        { key: 'property', wrapper: targetWrapper },
      ]);
    });

    it('should return the provider that an alias exported by an imported module stands for', async () => {
      const consumerModuleRef = new Module(
        class ConsumerModule {},
        new NestContainer(),
      );
      consumerModuleRef.addProvider(Host);
      consumerModuleRef.addImport(moduleRef);
      moduleRef.addExportedProviderOrModule('ALIAS');
      hostWrapper = consumerModuleRef.providers.get(Host)!;

      const result = await injector.resolveComponentWrapper(
        consumerModuleRef,
        'ALIAS',
        dependencyContext,
        hostWrapper,
        undefined,
        0,
      );

      expect(result).toBe(targetWrapper);
      expect(hostWrapper.getCtorMetadata()).toEqual([targetWrapper]);
    });

    it('should return the alias that another alias points to as its own dependency', async () => {
      const aliasWrapper = moduleRef.providers.get('ALIAS')!;
      const aliasOfAliasWrapper = moduleRef.providers.get('ALIAS_OF_ALIAS')!;

      const result = await injector.resolveComponentWrapper(
        moduleRef,
        'ALIAS',
        dependencyContext,
        aliasOfAliasWrapper,
        undefined,
        0,
      );

      expect(result).toBe(aliasWrapper);
      expect(aliasOfAliasWrapper.getCtorMetadata()).toEqual([aliasWrapper]);
    });

    it('should return an alias that was overridden as it is', async () => {
      const aliasWrapper = moduleRef.providers.get('ALIAS')!;
      moduleRef.replace('ALIAS', { isProvider: true, useValue: {} });

      const result = await injector.resolveComponentWrapper(
        moduleRef,
        'ALIAS',
        dependencyContext,
        hostWrapper,
        undefined,
        0,
      );

      expect(result).toBe(aliasWrapper);
    });

    it('should return an alias that points to another one in a cycle as it is', async () => {
      moduleRef.addProvider({ provide: 'FIRST', useExisting: 'SECOND' });
      moduleRef.addProvider({ provide: 'SECOND', useExisting: 'FIRST' });

      const result = await injector.resolveComponentWrapper(
        moduleRef,
        'FIRST',
        dependencyContext,
        hostWrapper,
        undefined,
        0,
      );

      expect(result).toBe(moduleRef.providers.get('FIRST'));
    });
  });

  describe('resolveComponentHost', () => {
    let module: any;
    beforeEach(() => {
      module = {
        providers: [],
      };
    });

    describe('when instanceWrapper is not resolved and does not have forward ref', () => {
      it('should call loadProvider', async () => {
        const wrapper = new InstanceWrapper({ isResolved: false });

        const loadStub = vi
          .spyOn(injector, 'loadProvider')
          .mockImplementation(() => null!);

        await injector.resolveComponentHost(module, wrapper);
        expect(loadStub).toHaveBeenCalled();
      });
      it('should not call loadProvider (isResolved)', async () => {
        const wrapper = new InstanceWrapper({ isResolved: true });
        const loadStub = vi
          .spyOn(injector, 'loadProvider')
          .mockImplementation(() => null!);

        await injector.resolveComponentHost(module, wrapper);
        expect(loadStub).not.toHaveBeenCalled();
      });
      it('should not call loadProvider (forwardRef)', async () => {
        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
        });
        const loadStub = vi
          .spyOn(injector, 'loadProvider')
          .mockImplementation(() => null!);

        await injector.resolveComponentHost(module, wrapper);
        expect(loadStub).not.toHaveBeenCalled();
      });
      it('should call loadProvider (forwardRef of a factory)', async () => {
        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
          metatype: () => ({}),
          inject: ['dependency'],
        });
        const loadStub = vi
          .spyOn(injector, 'loadProvider')
          .mockImplementation(() => null!);

        await injector.resolveComponentHost(module, wrapper);
        expect(loadStub).toHaveBeenCalled();
      });
    });

    describe('when instanceWrapper has async property', () => {
      it('should await instance', async () => {
        vi.spyOn(injector, 'loadProvider').mockImplementation(() => null!);

        const instance = Promise.resolve(true);
        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
          async: true,
          instance,
        });

        const result = await injector.resolveComponentHost(module, wrapper);
        expect(result.instance).toBe(true);
      });
    });

    describe('when the inquirer is also loaded for another context', () => {
      const contextId = { id: 3 };
      let inquirer: InstanceWrapper;
      let inquirerSignal: SettlementSignal;

      beforeEach(() => {
        vi.spyOn(injector, 'loadProvider').mockImplementation(() =>
          Promise.resolve(),
        );
        inquirer = new InstanceWrapper({
          isResolved: false,
          scope: Scope.REQUEST,
        });
        inquirerSignal = new SettlementSignal();
        inquirer.getInstanceByContextId(contextId).settlementSignal =
          inquirerSignal;
        inquirer.settlementSignal = new SettlementSignal();
      });

      it.each([
        ['without', false],
        ['with', true],
      ])(
        'should record a dependency %s forward ref in the signal of this context',
        async (_, forwardRef) => {
          const wrapper = new InstanceWrapper({
            isResolved: false,
            forwardRef,
            scope: Scope.REQUEST,
          });

          await injector.resolveComponentHost(module, wrapper, {
            contextId,
            inquirer,
          });

          expect(inquirerSignal.isCycle(wrapper.id)).toBe(true);
          expect(inquirer.settlementSignal!.isCycle(wrapper.id)).toBe(false);
        },
      );

      it('should follow the signal of the dependency for this context', async () => {
        const wrapper = new InstanceWrapper({
          isResolved: false,
          scope: Scope.REQUEST,
        });
        const dependencyOfWrapper = new InstanceWrapper();
        wrapper.settlementSignal = new SettlementSignal();
        wrapper.settlementSignal.insertRef(dependencyOfWrapper);

        await injector.resolveComponentHost(module, wrapper, {
          contextId,
          inquirer,
        });
        const dependencySignal = new SettlementSignal();
        dependencySignal.insertRef(inquirer);
        wrapper.getInstanceByContextId(contextId).settlementSignal =
          dependencySignal;

        expect(inquirerSignal.isCycle(inquirer.id)).toBe(true);
        expect(inquirerSignal.isCycle(dependencyOfWrapper.id)).toBe(false);
      });

      it('should record a dependency of a transient inquirer in the signal of its latest load', async () => {
        // a transient inquirer has an instance per inquirer of its own, which
        // the resolution context does not name
        const transientInquirer = new InstanceWrapper({
          isResolved: false,
          scope: Scope.TRANSIENT,
        });
        transientInquirer.settlementSignal = new SettlementSignal();
        const wrapper = new InstanceWrapper({
          isResolved: false,
          scope: Scope.REQUEST,
        });

        await injector.resolveComponentHost(module, wrapper, {
          contextId,
          inquirer: transientInquirer,
        });

        expect(transientInquirer.settlementSignal.isCycle(wrapper.id)).toBe(
          true,
        );
      });
    });

    describe('when instanceWrapper has forward ref and is in non-static context', () => {
      it('should call settlementSignal.error when loadProvider throws', async () => {
        const error = new Error('Test error');
        const settlementSignal = new SettlementSignal();
        const errorSpy = vi.spyOn(settlementSignal, 'error');

        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
        });

        const contextId = { id: 2 };
        const instanceHost = wrapper.getInstanceByContextId(contextId);
        instanceHost.donePromise = Promise.resolve();
        instanceHost.settlementSignal = settlementSignal;

        vi.spyOn(injector, 'loadProvider').mockImplementation(() =>
          Promise.reject(error),
        );

        await injector.resolveComponentHost(module, wrapper, {
          contextId,
        });
        await new Promise(resolve => setImmediate(resolve));

        expect(errorSpy).toHaveBeenCalledOnce();
        expect(errorSpy).toHaveBeenCalledWith(error);
      });

      it('should make "waitForDeferredLoads" reject for that context when loadProvider throws', async () => {
        const error = new Error('Test error');
        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
        });

        const contextId = { id: 2 };
        const instanceHost = wrapper.getInstanceByContextId(contextId);
        instanceHost.donePromise = Promise.resolve();

        vi.spyOn(injector, 'loadProvider').mockImplementation(() =>
          Promise.reject(error),
        );

        await injector.resolveComponentHost(module, wrapper, {
          contextId,
        });

        await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
          error,
        );
        // the instances of the context reference the provider that failed
        await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
          error,
        );
        await expect(
          injector.waitForDeferredLoads({ id: 3 }),
        ).resolves.toBeUndefined();
      });

      it('should reject with the error of the load it waits for instead of calling loadProvider', async () => {
        const error = new Error('Test error');
        const wrapper = new InstanceWrapper({
          isResolved: false,
          forwardRef: true,
        });

        const contextId = { id: 2 };
        const instanceHost = wrapper.getInstanceByContextId(contextId);
        // the load that the placeholder handed out belongs to has failed
        instanceHost.donePromise = Promise.resolve(error);

        const loadStub = vi.spyOn(injector, 'loadProvider');

        await injector.resolveComponentHost(module, wrapper, {
          contextId,
        });

        await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
          error,
        );
        expect(loadStub).not.toHaveBeenCalled();
      });

      describe('and it is durable', () => {
        let tenant: ContextId;
        let wrapper: InstanceWrapper;
        let dependent: InstanceWrapper;

        const createContextId = () => {
          const contextId: ContextId = {
            id: Math.random(),
            getParent: ({ isTreeDurable }) =>
              isTreeDurable ? tenant : contextId,
          };
          return contextId;
        };

        beforeEach(() => {
          tenant = { id: 1 };
          wrapper = new InstanceWrapper({
            token: 'TenantContext',
            scope: Scope.REQUEST,
            durable: true,
            isResolved: false,
            forwardRef: true,
          });
          wrapper.getInstanceByContextId(tenant).donePromise =
            Promise.resolve();

          dependent = new InstanceWrapper({
            token: 'Consumer',
            metatype: class Consumer {},
            isResolved: false,
          });
          dependent.addCtorMetadata(0, wrapper);
          // built for the tenant with the placeholder of the provider
          dependent.setInstanceByContextId(tenant, {
            instance: {},
            isResolved: true,
            isPending: true,
            donePromise: Promise.resolve(),
          });
        });

        it('should make "waitForDeferredLoads" reject for another context that uses a dependent of the provider when loadProvider throws', async () => {
          const error = new Error('Test error');
          let failLoad!: (err: unknown) => void;
          vi.spyOn(injector, 'loadProvider').mockImplementation(
            () => new Promise((_, reject) => (failLoad = reject)),
          );

          await injector.resolveComponentHost(module, wrapper, {
            contextId: createContextId(),
            inquirer: dependent,
          });
          const contextId = createContextId();
          await injector.resolveComponentHost(module, dependent, {
            contextId,
          });
          failLoad(error);

          await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
            error,
          );
        });

        it('should make the contexts waiting for a dependent of the provider reject when loadProvider throws', async () => {
          const error = new Error('Test error');
          vi.spyOn(injector, 'loadProvider').mockImplementation(() =>
            Promise.reject(error),
          );
          const settlementSignal = new SettlementSignal();
          // still being built for the tenant
          dependent.setInstanceByContextId(tenant, {
            instance: {},
            isResolved: false,
            isPending: true,
            donePromise: settlementSignal.asPromise(),
          });

          const contextId = createContextId();
          await injector.resolveComponentHost(module, wrapper, {
            contextId,
            inquirer: dependent,
          });
          const waitingLoad = injector.loadInstance(
            dependent,
            new Map(),
            module,
            { contextId: createContextId() },
          );
          await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
            error,
          );
          settlementSignal.complete();

          await expect(waitingLoad).rejects.toBe(error);
        });

        it('should load a dependent of the provider again for the next context when loadProvider throws', async () => {
          const error = new Error('Test error');
          const loadStub = vi
            .spyOn(injector, 'loadProvider')
            .mockImplementationOnce(() => Promise.reject(error))
            .mockImplementation(() => Promise.resolve());

          const contextId = createContextId();
          await injector.resolveComponentHost(module, wrapper, {
            contextId,
            inquirer: dependent,
          });
          await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
            error,
          );

          const nextContextId = createContextId();
          await injector.resolveComponentHost(module, dependent, {
            contextId: nextContextId,
          });

          expect(loadStub).toHaveBeenLastCalledWith(dependent, module, {
            contextId: nextContextId,
          });
          await expect(
            injector.waitForDeferredLoads(nextContextId),
          ).resolves.toBeUndefined();
        });

        it('should make the loads deferred for a dependent of the provider reject instead of loading it again when loadProvider throws', async () => {
          const error = new Error('Test error');
          const loadStub = vi
            .spyOn(injector, 'loadProvider')
            .mockImplementationOnce(() => Promise.reject(error))
            .mockImplementation(() => Promise.resolve());
          const settlementSignal = new SettlementSignal();
          // still being built for the tenant, and not awaited by its dependents
          dependent.forwardRef = true;
          dependent.setInstanceByContextId(tenant, {
            instance: {},
            isResolved: false,
            isPending: true,
            donePromise: settlementSignal.asPromise(),
          });

          const contextId = createContextId();
          await injector.resolveComponentHost(module, wrapper, {
            contextId,
            inquirer: dependent,
          });
          await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
            error,
          );
          // defers the load of the dependent until it is built
          const waitingContextId = createContextId();
          await injector.resolveComponentHost(module, dependent, {
            contextId: waitingContextId,
          });
          dependent.getInstanceByContextId(tenant).isResolved = true;
          settlementSignal.complete();

          await expect(
            injector.waitForDeferredLoads(waitingContextId),
          ).rejects.toBe(error);
          expect(loadStub).toHaveBeenCalledOnce();
        });

        describe('and a dependent of the provider is used through another injector', () => {
          // e.g., the one of a `ModuleRef`, a gateway or a microservice
          let anotherInjector: Injector;

          beforeEach(() => {
            anotherInjector = new Injector();
          });

          it('should load the dependent again for the next context when loadProvider throws', async () => {
            const error = new Error('Test error');
            vi.spyOn(injector, 'loadProvider').mockImplementation(() =>
              Promise.reject(error),
            );
            const loadStub = vi
              .spyOn(anotherInjector, 'loadProvider')
              .mockImplementation(() => Promise.resolve());

            const contextId = createContextId();
            await injector.resolveComponentHost(module, wrapper, {
              contextId,
              inquirer: dependent,
            });
            await expect(injector.waitForDeferredLoads(contextId)).rejects.toBe(
              error,
            );

            const nextContextId = createContextId();
            await anotherInjector.resolveComponentHost(module, dependent, {
              contextId: nextContextId,
            });

            expect(loadStub).toHaveBeenLastCalledWith(dependent, module, {
              contextId: nextContextId,
            });
          });

          it('should not make its "waitForDeferredLoads" wait for the loads deferred by the other injector for the same context', async () => {
            vi.spyOn(injector, 'loadProvider').mockImplementation(
              () => new Promise(() => {}),
            );

            const contextId = createContextId();
            await injector.resolveComponentHost(module, wrapper, {
              contextId,
              inquirer: dependent,
            });

            await expect(
              anotherInjector.waitForDeferredLoads(contextId),
            ).resolves.toBeUndefined();
          });
        });
      });
    });
  });

  describe('applyProperties', () => {
    describe('when instance is not an object', () => {
      it('should return undefined', () => {
        expect(injector.applyProperties('test', [])).toBeUndefined();
      });
    });

    describe('when instance is an object', () => {
      it('should apply each not nil property', () => {
        const properties = [
          { key: 'one', instance: {} },
          { key: 'two', instance: null },
          { key: 'three', instance: true },
        ];
        const obj: Record<any, any> = {};
        injector.applyProperties(obj, properties as PropertyDependency[]);

        expect(obj.one).toEqual(properties[0].instance);
        expect(obj.two).toBeUndefined();
        expect(obj.three).toEqual(properties[2].instance);
      });
    });
  });

  describe('instantiateClass', () => {
    class TestClass {}

    describe('when context is static', () => {
      it('should instantiate class', async () => {
        const wrapper = new InstanceWrapper({ metatype: TestClass });
        await injector.instantiateClass([], wrapper, wrapper, {
          contextId: STATIC_CONTEXT,
        });

        expect(wrapper.instance).not.toBeUndefined();
        expect(wrapper.instance).toBeInstanceOf(TestClass);
      });
      it('should call factory', async () => {
        const wrapper = new InstanceWrapper({
          inject: [],
          metatype: (() => ({})) as any,
        });
        await injector.instantiateClass([], wrapper, wrapper, {
          contextId: STATIC_CONTEXT,
        });

        expect(wrapper.instance).not.toBeUndefined();
      });
      it('should apply the instance decorator when registered', async () => {
        const decorated = { decorated: true };
        const instrumentedInjector = new Injector({
          preview: false,
          instanceDecorator: () => decorated,
        });
        const wrapper = new InstanceWrapper({ metatype: TestClass });
        await instrumentedInjector.instantiateClass([], wrapper, wrapper, {
          contextId: STATIC_CONTEXT,
        });

        expect(wrapper.instance).toBe(decorated);
      });
      it('should keep the original instance when the instance decorator throws', async () => {
        const instrumentedInjector = new Injector({
          preview: false,
          instanceDecorator: () => {
            throw new Error('cannot inspect');
          },
        });
        const wrapper = new InstanceWrapper({ metatype: TestClass });
        await instrumentedInjector.instantiateClass([], wrapper, wrapper, {
          contextId: STATIC_CONTEXT,
        });

        expect(wrapper.instance).toBeInstanceOf(TestClass);
      });
    });
    describe('when context is not static', () => {
      it('should not instantiate class', async () => {
        const ctx = { id: 3 };
        const wrapper = new InstanceWrapper({ metatype: TestClass });
        await injector.instantiateClass([], wrapper, wrapper, {
          contextId: ctx,
        });

        expect(wrapper.instance).toBeUndefined();
        expect(wrapper.getInstanceByContextId(ctx).isResolved).toBe(true);
      });

      it('should not call factory', async () => {
        const wrapper = new InstanceWrapper({
          inject: [],
          metatype: vi.fn() as any,
        });
        await injector.instantiateClass([], wrapper, wrapper, {
          contextId: { id: 2 },
        });
        expect(wrapper.instance).toBeUndefined();
        expect(wrapper.metatype as any).not.toHaveBeenCalled();
      });
    });
  });

  describe('loadPerContext', () => {
    class TestClass {}

    it('should load instance per context id', async () => {
      const container = new NestContainer();
      const moduleCtor = class TestModule {};
      const ctx = STATIC_CONTEXT;
      const { moduleRef } = (await container.addModule(moduleCtor, []))!;

      moduleRef.addProvider({
        provide: TestClass,
        useClass: TestClass,
      });

      const instance = await injector.loadPerContext(
        new TestClass(),
        moduleRef,
        moduleRef.providers,
        ctx,
      );
      expect(instance).toBeInstanceOf(TestClass);
    });

    it('should load an instance registered under a token other than its class', async () => {
      const container = new NestContainer();
      const moduleCtor = class TestModule {};
      const { moduleRef } = (await container.addModule(moduleCtor, []))!;

      moduleRef.addProvider({
        provide: 'TOKEN',
        useClass: TestClass,
      });
      const wrapper = moduleRef.providers.get('TOKEN')!;
      injector.loadPrototype(wrapper, moduleRef.providers);

      const instance = await injector.loadPerContext(
        wrapper.instance,
        moduleRef,
        moduleRef.providers,
        STATIC_CONTEXT,
      );
      expect(instance).toBeInstanceOf(TestClass);
      expect(instance).toBe(wrapper.instance);
    });

    it('should load the registration that holds the instance when its class is registered under another token as well', async () => {
      @Injectable({ scope: Scope.REQUEST })
      class ScopedClass {}

      const container = new NestContainer();
      const moduleCtor = class TestModule {};
      const { moduleRef } = (await container.addModule(moduleCtor, []))!;

      moduleRef.addProvider(ScopedClass);
      moduleRef.addProvider({ provide: 'TOKEN', useClass: ScopedClass });
      const classWrapper = moduleRef.providers.get(ScopedClass)!;
      const tokenWrapper = moduleRef.providers.get('TOKEN')!;
      injector.loadPrototype(classWrapper, moduleRef.providers);
      injector.loadPrototype(tokenWrapper, moduleRef.providers);

      const contextId = { id: 2 };
      const instance = await injector.loadPerContext(
        tokenWrapper.instance,
        moduleRef,
        moduleRef.providers,
        contextId,
      );
      expect(instance).toBeInstanceOf(ScopedClass);
      expect(instance).toBe(
        tokenWrapper.getInstanceByContextId(contextId, tokenWrapper.id)
          .instance,
      );
      expect(
        classWrapper.getInstanceByContextId(contextId, classWrapper.id)
          .isResolved,
      ).toBe(false);
    });

    describe('when a transient provider depends on a durable one', () => {
      @Injectable({ scope: Scope.REQUEST, durable: true })
      class TenantDatabase {}

      @Injectable({ scope: Scope.TRANSIENT })
      class ProfileLoader {
        constructor(
          @Inject(TenantDatabase) public readonly database: TenantDatabase,
        ) {}
      }

      @Injectable({ scope: Scope.REQUEST })
      class CurrentUser {
        constructor(
          @Inject(ProfileLoader) public readonly loader: ProfileLoader,
        ) {}
      }

      @Injectable()
      class TenantSettings {
        constructor(
          @Inject(ProfileLoader) public readonly loader: ProfileLoader,
        ) {}
      }

      const tenant: ContextId = { id: 1 };
      const createContextId = () => {
        const contextId: ContextId = {
          id: Math.random(),
          getParent: ({ isTreeDurable }) =>
            isTreeDurable ? tenant : contextId,
        };
        return contextId;
      };

      let moduleRef: Module;
      const load = <T>(type: Type<T>): Promise<T> =>
        injector.loadPerContext(
          Object.create(type.prototype),
          moduleRef,
          moduleRef.providers,
          createContextId(),
        );

      beforeEach(async () => {
        const container = new NestContainer();
        ({ moduleRef } = (await container.addModule(class TestModule {}, []))!);
        [TenantDatabase, ProfileLoader, CurrentUser, TenantSettings].forEach(
          provider => moduleRef.addProvider(provider),
        );
      });

      it('should create it for every instance of a consumer that is not durable', async () => {
        const first = await load(CurrentUser);
        const second = await load(CurrentUser);

        expect(second).not.toBe(first);
        expect(second.loader).toBeInstanceOf(ProfileLoader);
        expect(second.loader).not.toBe(first.loader);
        expect(second.loader.database).toBe(first.loader.database);
      });

      it('should create it once for a durable consumer', async () => {
        const first = await load(TenantSettings);
        const second = await load(TenantSettings);

        expect(second).toBe(first);
        expect(second.loader).toBeInstanceOf(ProfileLoader);
        expect(second.loader.database).toBeInstanceOf(TenantDatabase);
      });

      it('should create it for every context that it is resolved in', async () => {
        const first = await load(ProfileLoader);
        const second = await load(ProfileLoader);

        expect(second).not.toBe(first);
        expect(second.database).toBe(first.database);
      });
    });
  });

  describe('loadEnhancersPerContext', () => {
    it('should resolve an explicit enhancer list without changing a singleton dependency tree', async () => {
      class Gateway {}
      @Injectable({ scope: Scope.TRANSIENT })
      class Enhancer {
        readonly constructed = true;
      }
      const moduleRef = new Module(class {}, new NestContainer());
      moduleRef.addProvider(Gateway);
      moduleRef.addInjectable(Enhancer, 'guard');
      const wrapper = moduleRef.providers.get(Gateway)!;
      const enhancer = moduleRef.injectables.get(Enhancer)!;
      const firstContext = { id: 1 };
      const secondContext = { id: 2 };

      await injector.loadEnhancersPerContext(wrapper, firstContext, wrapper, [
        enhancer,
      ]);
      const firstInstance = enhancer.getInstanceByContextId(
        firstContext,
        wrapper.id,
      ).instance;
      await injector.loadEnhancersPerContext(wrapper, firstContext, wrapper, [
        enhancer,
      ]);
      await injector.loadEnhancersPerContext(wrapper, secondContext, wrapper, [
        enhancer,
      ]);

      expect(firstInstance.constructed).toBe(true);
      expect(
        enhancer.getInstanceByContextId(firstContext, wrapper.id).instance,
      ).toBe(firstInstance);
      expect(
        enhancer.getInstanceByContextId(secondContext, wrapper.id).instance,
      ).not.toBe(firstInstance);
      expect(wrapper.isDependencyTreeStatic()).toBe(true);
      expect(wrapper.getEnhancersMetadata()).toBeUndefined();
    });

    it('should load enhancers per context id', async () => {
      const contextId = { id: 1 };
      const wrapper = new InstanceWrapper();
      wrapper.addEnhancerMetadata(
        new InstanceWrapper({
          host: new Module(class {}, new NestContainer()),
        }),
      );
      wrapper.addEnhancerMetadata(
        new InstanceWrapper({
          host: new Module(class {}, new NestContainer()),
        }),
      );

      const loadInstanceStub = vi
        .spyOn(injector, 'loadInstance')
        .mockImplementation(async () => ({}) as any);

      await injector.loadEnhancersPerContext(wrapper, contextId);
      expect(loadInstanceStub).toHaveBeenCalledTimes(2);
    });

    it('should load each enhancer with the given inquirer', async () => {
      const contextId = { id: 1 };
      const inquirer = new InstanceWrapper();
      const wrapper = new InstanceWrapper();
      wrapper.addEnhancerMetadata(
        new InstanceWrapper({
          host: new Module(class {}, new NestContainer()),
        }),
      );

      const loadInstanceStub = vi
        .spyOn(injector, 'loadInstance')
        .mockImplementation(async () => ({}) as any);

      await injector.loadEnhancersPerContext(wrapper, contextId, inquirer);
      expect(loadInstanceStub).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ contextId, inquirer }),
      );
    });

    it('should return early when wrapper has no enhancers', async () => {
      const contextId = { id: 1 };
      const wrapper = new InstanceWrapper();
      const loadInstanceStub = vi.spyOn(injector, 'loadInstance');

      await injector.loadEnhancersPerContext(wrapper, contextId);
      await injector.loadEnhancersPerContext(wrapper, contextId, wrapper, []);

      expect(loadInstanceStub).not.toHaveBeenCalled();
    });
  });

  describe('loadCtorMetadata', () => {
    it('should resolve ctor metadata', async () => {
      const wrapper = new InstanceWrapper();
      wrapper.addCtorMetadata(0, new InstanceWrapper());
      wrapper.addCtorMetadata(1, new InstanceWrapper());

      const resolveComponentHostStub = vi
        .spyOn(injector, 'resolveComponentHost')
        .mockImplementation(async () => new InstanceWrapper());

      await injector.loadCtorMetadata(
        wrapper.getCtorMetadata(),
        STATIC_CONTEXT,
      );
      expect(resolveComponentHostStub).toHaveBeenCalledTimes(2);
    });
  });

  describe('loadPropertiesMetadata', () => {
    it('should resolve properties metadata', async () => {
      const wrapper = new InstanceWrapper();
      wrapper.addPropertiesMetadata('key1', new InstanceWrapper());
      wrapper.addPropertiesMetadata('key2', new InstanceWrapper());

      const resolveComponentHostStub = vi
        .spyOn(injector, 'resolveComponentHost')
        .mockImplementation(async () => new InstanceWrapper());

      await injector.loadPropertiesMetadata(
        wrapper.getPropertiesMetadata(),
        STATIC_CONTEXT,
      );
      expect(resolveComponentHostStub).toHaveBeenCalledTimes(2);
    });
  });

  describe('resolveConstructorParams', () => {
    it('should call "loadCtorMetadata" if metadata is not undefined', async () => {
      const wrapper = new InstanceWrapper();
      const metadata = [];
      vi.spyOn(wrapper, 'getCtorMetadata').mockImplementation(() => metadata);

      const loadCtorMetadataSpy = vi.spyOn(injector, 'loadCtorMetadata');
      await injector.resolveConstructorParams(
        wrapper,
        null!,
        [],
        () => {
          expect(loadCtorMetadataSpy).toHaveBeenCalled();
        },
        { id: 2 },
      );
    });

    describe('when a dependency is optional', () => {
      const error = new Error('Test error');
      const inject = [{ token: 'Dependency', optional: true }];

      let moduleRef: Module;
      let wrapper: InstanceWrapper;
      let callback: MockInstance;

      beforeEach(async () => {
        const container = new NestContainer();
        ({ moduleRef } = (await container.addModule(class TestModule {}, []))!);
        wrapper = new InstanceWrapper({ name: 'Host', inject });
        callback = vi.fn();
      });

      // e.g., a request-scoped provider whose constructor throws for the request
      const addFailingDependency = () =>
        moduleRef.addProvider({
          provide: 'Dependency',
          scope: Scope.REQUEST,
          useFactory: () => {
            throw error;
          },
        });

      it('should pass "undefined" when it is missing', async () => {
        await injector.resolveConstructorParams(
          wrapper,
          moduleRef,
          inject,
          callback as any,
          { contextId: { id: 2 } },
        );
        expect(callback).toHaveBeenCalledWith([undefined], 0);
      });

      it('should rethrow when it is found but fails to load for a context', async () => {
        addFailingDependency();

        await expect(
          injector.resolveConstructorParams(
            wrapper,
            moduleRef,
            inject,
            callback as any,
            { contextId: { id: 2 } },
          ),
        ).rejects.toBe(error);
        expect(callback).not.toHaveBeenCalled();
      });
    });

    it('should invoke callback with empty args for empty constructor dependencies and reflect in-place metadata or inject mutations', async () => {
      @Injectable({ scope: Scope.REQUEST })
      class Dep {}

      @Injectable({ scope: Scope.REQUEST })
      class DynamicHost {}

      const container = new NestContainer();
      const { moduleRef } = (await container.addModule(
        class TestModule {},
        [],
      ))!;
      moduleRef.addProvider(Dep);
      moduleRef.addProvider(DynamicHost);

      const classWrapper = moduleRef.providers.get(DynamicHost)!;
      const callback = vi.fn();

      await injector.resolveConstructorParams(
        classWrapper,
        moduleRef,
        undefined,
        callback,
        { contextId: { id: 1 } },
      );
      expect(callback).toHaveBeenNthCalledWith(1, [], 0);

      // Adding param metadata in place after an empty resolution must still take effect
      Reflect.defineMetadata(PARAMTYPES_METADATA, [Dep], DynamicHost);
      await injector.resolveConstructorParams(
        classWrapper,
        moduleRef,
        undefined,
        callback,
        { contextId: { id: 2 } },
      );
      expect(callback).toHaveBeenNthCalledWith(2, [expect.any(Dep)], 1);

      // Mutating a factory inject array in place after an empty resolution must also take effect
      const inject: any[] = [];
      const factoryWrapper = new InstanceWrapper({
        name: 'DynamicFactory',
        metatype: (...args: unknown[]) => args,
        inject,
        scope: Scope.REQUEST,
      });
      await injector.resolveConstructorParams(
        factoryWrapper,
        moduleRef,
        inject,
        callback,
        { contextId: { id: 3 } },
      );
      expect(callback).toHaveBeenNthCalledWith(3, [], 0);

      inject.push(Dep);
      await injector.resolveConstructorParams(
        factoryWrapper,
        moduleRef,
        inject,
        callback,
        { contextId: { id: 4 } },
      );
      expect(callback).toHaveBeenNthCalledWith(4, [expect.any(Dep)], 1);
    });

    it('should release detached wrappers when constructor dependencies are empty', async () => {
      class EmptyHost {}

      const container = new NestContainer();
      const { moduleRef } = (await container.addModule(
        class TestModule {},
        [],
      ))!;
      const wrapper = new InstanceWrapper({
        name: 'EmptyHost',
        metatype: EmptyHost,
      });
      const parentInquirer = new InstanceWrapper({ name: 'ParentInquirer' });
      wrapper.detachFromDependencies();
      parentInquirer.detachFromDependencies();

      const wrapperDetachSpy = vi.spyOn(wrapper, 'detachFromDependencies');
      const parentDetachSpy = vi.spyOn(
        parentInquirer,
        'detachFromDependencies',
      );

      await injector.resolveConstructorParams(
        wrapper,
        moduleRef,
        undefined,
        () => {},
        { contextId: { id: 1 } },
        parentInquirer,
      );

      expect(wrapperDetachSpy).toHaveBeenCalledOnce();
      expect(parentDetachSpy).toHaveBeenCalledOnce();
    });
  });

  describe('resolveProperties', () => {
    it('should call "loadPropertiesMetadata" if metadata is not undefined', async () => {
      const wrapper = new InstanceWrapper();
      const metadata = [];
      vi.spyOn(wrapper, 'getPropertiesMetadata').mockImplementation(
        () => metadata,
      );

      const loadPropertiesMetadataSpy = vi.spyOn(
        injector,
        'loadPropertiesMetadata',
      );
      await injector.resolveProperties(wrapper, null!, null!, { id: 2 });
      expect(loadPropertiesMetadataSpy).toHaveBeenCalled();
    });

    it('should resolve each property if properties metadata is incomplete', async () => {
      class Host {
        @Inject('Provider1') key1: unknown;
        @Inject('Provider2') key2: unknown;
      }
      const wrapper = new InstanceWrapper({ name: 'Host', metatype: Host });
      wrapper.addPropertiesMetadata('key1', new InstanceWrapper());

      const loadPropertiesMetadataSpy = vi.spyOn(
        injector,
        'loadPropertiesMetadata',
      );
      const resolveSingleParamSpy = vi
        .spyOn(injector, 'resolveSingleParam')
        .mockImplementation(async () => new InstanceWrapper());
      vi.spyOn(injector, 'resolveComponentHost').mockImplementation(
        async () => new InstanceWrapper(),
      );

      await injector.resolveProperties(wrapper, null!, null!, {
        contextId: { id: 2 },
      });

      expect(loadPropertiesMetadataSpy).not.toHaveBeenCalled();
      expect(resolveSingleParamSpy).toHaveBeenCalledTimes(2);
    });

    describe('when a property is optional', () => {
      const error = new Error('Test error');

      class Host {
        @Optional() @Inject('Dependency') key: unknown;
      }

      let moduleRef: Module;
      let wrapper: InstanceWrapper;

      beforeEach(async () => {
        const container = new NestContainer();
        ({ moduleRef } = (await container.addModule(class TestModule {}, []))!);
        wrapper = new InstanceWrapper({ name: 'Host', metatype: Host });
      });

      // e.g., a request-scoped provider whose constructor throws for the request
      const addFailingDependency = () =>
        moduleRef.addProvider({
          provide: 'Dependency',
          scope: Scope.REQUEST,
          useFactory: () => {
            throw error;
          },
        });

      it('should leave it "undefined" when it is missing', async () => {
        const [property] = await injector.resolveProperties(
          wrapper,
          moduleRef,
          undefined,
          { contextId: { id: 2 } },
        );
        expect(property.instance).toBeUndefined();
      });

      it('should rethrow when it is found but fails to load for a context', async () => {
        addFailingDependency();

        await expect(
          injector.resolveProperties(wrapper, moduleRef, undefined, {
            contextId: { id: 2 },
          }),
        ).rejects.toBe(error);
      });
    });

    it('should return an empty array for classes without property dependencies and reflect in-place metadata updates', async () => {
      class DynamicHost {}

      const container = new NestContainer();
      const { moduleRef } = (await container.addModule(
        class TestModule {},
        [],
      ))!;
      moduleRef.addProvider({ provide: 'DEP', useValue: 'resolved-value' });
      const wrapper = new InstanceWrapper({
        name: 'DynamicHost',
        metatype: DynamicHost,
      });

      expect(
        await injector.resolveProperties(wrapper, moduleRef, undefined, {
          contextId: { id: 1 },
        }),
      ).toEqual([]);

      // Adding property metadata in place after an empty resolution must still take effect
      Reflect.defineMetadata(
        PROPERTY_DEPS_METADATA,
        [{ key: 'prop', type: 'DEP' }],
        DynamicHost,
      );
      const resolved = await injector.resolveProperties(
        wrapper,
        moduleRef,
        undefined,
        { contextId: { id: 2 } },
      );

      expect(resolved).toEqual([
        expect.objectContaining({ key: 'prop', instance: 'resolved-value' }),
      ]);
    });

    it('should release detached wrappers when property dependencies are empty', async () => {
      class EmptyHost {}

      const container = new NestContainer();
      const { moduleRef } = (await container.addModule(
        class TestModule {},
        [],
      ))!;
      const wrapper = new InstanceWrapper({
        name: 'EmptyHost',
        metatype: EmptyHost,
      });
      const parentInquirer = new InstanceWrapper({ name: 'ParentInquirer' });
      wrapper.detachFromDependencies();
      parentInquirer.detachFromDependencies();

      const wrapperDetachSpy = vi.spyOn(wrapper, 'detachFromDependencies');
      const parentDetachSpy = vi.spyOn(
        parentInquirer,
        'detachFromDependencies',
      );

      expect(
        await injector.resolveProperties(
          wrapper,
          moduleRef,
          undefined,
          { contextId: { id: 1 } },
          parentInquirer,
        ),
      ).toEqual([]);
      expect(wrapperDetachSpy).toHaveBeenCalledOnce();
      expect(parentDetachSpy).toHaveBeenCalledOnce();
    });

    it('should resolve a 500-level acyclic request-scoped property dependency chain without overflowing the call stack', async () => {
      interface ChainNodeInstance {
        readonly level: number;
        next?: ChainNodeInstance;
      }

      const depth = 500;
      const container = new NestContainer();
      const { moduleRef } = (await container.addModule(
        class DeepChainModule {},
        [],
      ))!;

      const classes: Array<Type<ChainNodeInstance>> = [];
      for (let i = 0; i < depth; i++) {
        @Injectable({ scope: Scope.REQUEST })
        class ChainNode implements ChainNodeInstance {
          public readonly level = i;
          public next?: ChainNodeInstance;
        }
        Object.defineProperty(ChainNode, 'name', { value: `ChainNode_${i}` });
        if (i > 0) {
          Inject(classes[i - 1])(ChainNode.prototype, 'next');
        }
        classes.push(ChainNode);
        moduleRef.addProvider(ChainNode);
      }

      const topClass = classes[depth - 1];
      const topWrapper = moduleRef.providers.get(topClass)!;

      // First request populates propertiesMetadata; second request takes the
      // cached metadata path where synchronous empty-ctor recursion overflows
      // the call stack if resolveConstructorParams lacks a microtask boundary.
      for (const contextId of [{ id: 1 }, { id: 2 }]) {
        await injector.loadInstance(
          topWrapper,
          moduleRef.providers,
          moduleRef,
          {
            contextId,
          },
        );

        let node = topWrapper.getInstanceByContextId(contextId).instance as
          ChainNodeInstance | undefined;
        let count = 0;
        while (node) {
          expect(node.level).toBe(depth - 1 - count);
          node = node.next;
          count++;
        }
        expect(count).toBe(depth);
      }
    });
  });

  describe('reflectProperties', () => {
    it('should throw when PROPERTY_DEPS_METADATA is a non-array truthy object', () => {
      class InvalidMetadataHost {}
      Reflect.defineMetadata(
        PROPERTY_DEPS_METADATA,
        { invalid: true },
        InvalidMetadataHost,
      );

      expect(() => injector.reflectProperties(InvalidMetadataHost)).toThrow(
        TypeError,
      );
    });
  });

  describe('getClassDependencies', () => {
    it('should return an array that consists of deps and optional dep ids', async () => {
      class FixtureDep1 {}
      class FixtureDep2 {}

      @Injectable()
      class FixtureClass {
        constructor(
          private dep1: FixtureDep1,
          @Optional() private dep2: FixtureDep2,
        ) {}
      }

      const wrapper = new InstanceWrapper({ metatype: FixtureClass });
      const [dependencies, optionalDependenciesIds] =
        injector.getClassDependencies(wrapper);

      expect(dependencies).toEqual([FixtureDep1, FixtureDep2]);
      expect(optionalDependenciesIds).toEqual([1]);
    });

    it('should not mutate the constructor metadata', async () => {
      class FixtureDep1 {}
      /** This needs to be something other than FixtureDep1 so the test can ensure that the metadata was not mutated */
      const injectionToken = 'test_token';

      @Injectable()
      class FixtureClass {
        constructor(@Inject(injectionToken) private dep1: FixtureDep1) {}
      }

      const wrapper = new InstanceWrapper({ metatype: FixtureClass });
      const [dependencies] = injector.getClassDependencies(wrapper);
      expect(dependencies).toEqual([injectionToken]);

      const paramtypes = Reflect.getMetadata(PARAMTYPES_METADATA, FixtureClass);
      expect(paramtypes).toEqual([FixtureDep1]);
    });

    describe('when the class extends a class with @Optional() constructor parameters', () => {
      class FixtureDep1 {}
      class FixtureDep2 {}

      @Injectable()
      class ParentClass {
        constructor(
          private dep1: FixtureDep1,
          @Optional() private dep2: FixtureDep2,
        ) {}
      }

      it('should inherit the optional dep ids when the constructor is not redeclared', () => {
        @Injectable()
        class ChildClass extends ParentClass {}

        @Injectable()
        class GrandChildClass extends ChildClass {}

        for (const metatype of [ChildClass, GrandChildClass]) {
          const wrapper = new InstanceWrapper({ metatype });
          const [dependencies, optionalDependenciesIds] =
            injector.getClassDependencies(wrapper);

          expect(dependencies).toEqual([FixtureDep1, FixtureDep2]);
          expect(optionalDependenciesIds).toEqual([1]);
        }
      });

      it('should use only its own optional dep ids when the constructor is redeclared', () => {
        @Injectable()
        class ChildClass extends ParentClass {
          constructor(dep2: FixtureDep2, @Optional() dep1: FixtureDep1) {
            super(dep1, dep2);
          }
        }

        @Injectable()
        class ChildWithoutOptionalClass extends ParentClass {
          constructor(dep1: FixtureDep1, dep2: FixtureDep2) {
            super(dep1, dep2);
          }
        }

        @Injectable()
        class ChildWithEmptyConstructorClass extends ParentClass {
          constructor() {
            super(new FixtureDep1(), new FixtureDep2());
          }
        }

        expect(
          injector.getClassDependencies(
            new InstanceWrapper({ metatype: ChildClass }),
          ),
        ).toEqual([[FixtureDep2, FixtureDep1], [1]]);
        expect(
          injector.getClassDependencies(
            new InstanceWrapper({ metatype: ChildWithoutOptionalClass }),
          ),
        ).toEqual([[FixtureDep1, FixtureDep2], []]);
        expect(
          injector.getClassDependencies(
            new InstanceWrapper({ metatype: ChildWithEmptyConstructorClass }),
          ),
        ).toEqual([[], []]);
      });
    });
  });

  describe('getFactoryProviderDependencies', () => {
    it('should return an array that consists of deps and optional dep ids', async () => {
      class FixtureDep1 {}
      class FixtureDep2 {}

      const wrapper = new InstanceWrapper({
        inject: [
          FixtureDep1,
          { token: FixtureDep2, optional: true },
          { token: FixtureDep2, optional: false },
          {} as any,
        ],
      });
      const [dependencies, optionalDependenciesIds] =
        injector.getFactoryProviderDependencies(wrapper);

      expect(dependencies).toEqual([FixtureDep1, FixtureDep2, FixtureDep2, {}]);
      expect(optionalDependenciesIds).toEqual([1]);
    });

    it('should throw "UndefinedDependencyException" instead of a raw TypeError when an inject entry is null', () => {
      const wrapper = new InstanceWrapper({
        name: 'TOKEN',
        inject: [null as any],
      });

      expect(() => injector.getFactoryProviderDependencies(wrapper)).toThrow(
        UndefinedDependencyException,
      );
    });

    it('should throw "UndefinedDependencyException" instead of a raw TypeError when an inject entry is undefined', () => {
      const wrapper = new InstanceWrapper({
        name: 'TOKEN',
        inject: [undefined as any],
      });

      expect(() => injector.getFactoryProviderDependencies(wrapper)).toThrow(
        UndefinedDependencyException,
      );
    });

    it('should throw "UndefinedDependencyException" when an inject entry is an object with a null token', () => {
      const wrapper = new InstanceWrapper({
        name: 'TOKEN',
        inject: [{ token: null } as any],
      });

      expect(() => injector.getFactoryProviderDependencies(wrapper)).toThrow(
        UndefinedDependencyException,
      );
    });

    it('should throw "UndefinedDependencyException" when inject is a sparse array', () => {
      const inject: unknown[] = [];
      inject[0] = 'A';
      inject[2] = 'C';

      const wrapper = new InstanceWrapper({
        name: 'TOKEN',
        inject: inject as any,
      });

      expect(() => injector.getFactoryProviderDependencies(wrapper)).toThrow(
        UndefinedDependencyException,
      );
    });

    it('should iterate a custom Array subclass overriding Symbol.iterator even when length is 0', () => {
      class FixtureDep1 {}
      class FixtureDep2 {}

      class CustomInjectArray extends Array<any> {
        *[Symbol.iterator]() {
          yield FixtureDep1;
          yield { token: FixtureDep2, optional: true };
        }
      }

      const inject = new CustomInjectArray();
      expect(inject.length).toBe(0);

      const wrapper = new InstanceWrapper({
        name: 'CUSTOM_ITERABLE_FACTORY',
        inject,
      });
      const [dependencies, optionalDependenciesIds] =
        injector.getFactoryProviderDependencies(wrapper);

      expect(dependencies).toEqual([FixtureDep1, FixtureDep2]);
      expect(optionalDependenciesIds).toEqual([1]);
    });
  });

  describe('addDependencyMetadata', () => {
    interface IInjector extends Omit<Injector, 'addDependencyMetadata'> {
      addDependencyMetadata: (
        keyOrIndex: symbol | string | number,
        hostWrapper: InstanceWrapper,
        instanceWrapper: InstanceWrapper,
      ) => void;
    }

    let exposedInjector: IInjector;
    let hostWrapper: InstanceWrapper;
    let instanceWrapper: InstanceWrapper;

    beforeEach(() => {
      exposedInjector = injector as unknown as IInjector;
      hostWrapper = new InstanceWrapper();
      instanceWrapper = new InstanceWrapper();
    });

    it('should add dependency metadata to PropertiesMetadata when key is symbol', async () => {
      const addPropertiesMetadataSpy = vi.spyOn(
        hostWrapper,
        'addPropertiesMetadata',
      );

      const key = Symbol.for('symbol');
      exposedInjector.addDependencyMetadata(key, hostWrapper, instanceWrapper);

      expect(addPropertiesMetadataSpy).toHaveBeenCalled();
    });

    it('should add dependency metadata to PropertiesMetadata when key is string', async () => {
      const addPropertiesMetadataSpy = vi.spyOn(
        hostWrapper,
        'addPropertiesMetadata',
      );

      const key = 'string';
      exposedInjector.addDependencyMetadata(key, hostWrapper, instanceWrapper);

      expect(addPropertiesMetadataSpy).toHaveBeenCalled();
    });

    it('should add dependency metadata to CtorMetadata when key is number', async () => {
      const addCtorMetadataSpy = vi.spyOn(hostWrapper, 'addCtorMetadata');

      const key = 0;
      exposedInjector.addDependencyMetadata(key, hostWrapper, instanceWrapper);

      expect(addCtorMetadataSpy).toHaveBeenCalled();
    });
  });
});
