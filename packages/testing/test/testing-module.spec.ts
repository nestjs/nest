import { Module as ModuleDecorator } from '@nestjs/common';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { ApplicationConfig } from '@nestjs/core/application-config';
import { NestContainer } from '@nestjs/core/injector/container';
import { Module } from '@nestjs/core/injector/module';
import { NestApplicationContext } from '@nestjs/core';
import { NoopGraphInspector } from '@nestjs/core/inspector/noop-graph-inspector';
import * as internal from '@nestjs/common/internal';
import { tryLoadPackage } from '@nestjs/common/internal';
import { Test } from '../test.js';
import { TestingModule as TM } from '../testing-module.js';
import * as requirePackageUtil from '../utils/require-package.util.js';

class MockNestMicroservice {
  constructor(
    public container: any,
    public options: any,
    public graphInspector: any,
    public applicationConfig: any,
  ) {}
}

function createMockAdapter(extraProps: Record<string, any> = {}) {
  return {
    patch() {},
    initHttpServer() {},
    getHttpServer() {
      return {};
    },
    close() {},
    ...extraProps,
  };
}

describe('TestingModule', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('should extend NestApplicationContext', () => {
      const container = new NestContainer();
      const rootModule = new Module(class _RootTest {}, container);

      const module = new TM(
        container,
        NoopGraphInspector,
        rootModule,
        new ApplicationConfig(),
      );
      expect(module).toBeInstanceOf(NestApplicationContext);
    });
  });

  describe('optional packages', () => {
    const compile = () => Test.createTestingModule({}).compile();

    it('should be preloaded when require() returns other modules than import', async () => {
      vi.spyOn(requirePackageUtil, 'canRequireImportedModules').mockReturnValue(
        false,
      );
      const tryLoad = vi
        .spyOn(internal, 'tryLoadPackage')
        .mockResolvedValue(null);

      await compile();

      expect(tryLoad.mock.calls.map(([name]) => name)).toEqual([
        '@nestjs/platform-express',
        '@nestjs/microservices',
      ]);
    });

    it('should only be loaded once an application needs them', async () => {
      class MockExpressAdapter {
        patch() {}
        initHttpServer() {}
        getHttpServer() {}
      }
      vi.spyOn(requirePackageUtil, 'canRequireImportedModules').mockReturnValue(
        true,
      );
      const tryLoad = vi.spyOn(internal, 'tryLoadPackage');
      const requirePackage = vi
        .spyOn(requirePackageUtil, 'requirePackage')
        .mockImplementation(name =>
          name === '@nestjs/platform-express'
            ? { ExpressAdapter: MockExpressAdapter }
            : { NestMicroservice: MockNestMicroservice },
        );
      vi.spyOn(internal, 'loadPackageSync').mockImplementation(
        (_name, _context, loaderFn) => loaderFn!(),
      );

      const module = await compile();
      expect(tryLoad).not.toHaveBeenCalled();
      expect(requirePackage).not.toHaveBeenCalled();

      const app = module.createNestApplication();
      expect(app.getHttpAdapter()).toBeInstanceOf(MockExpressAdapter);
      expect(requirePackage.mock.calls).toEqual([['@nestjs/platform-express']]);

      expect(module.createNestMicroservice({})).toBeInstanceOf(
        MockNestMicroservice,
      );
    });
  });

  describe('createNestMicroservice', () => {
    it('should create a NestMicroservice with the provided options', async () => {
      await tryLoadPackage('@nestjs/microservices', () => ({
        NestMicroservice: MockNestMicroservice,
      }));

      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const options = { transport: 0 };
      const microservice = module.createNestMicroservice(options);

      expect((microservice as any).options).toBe(options);
    });

    it('should log through the console when "forceConsole" is true', async () => {
      await tryLoadPackage('@nestjs/microservices', () => ({
        NestMicroservice: MockNestMicroservice,
      }));

      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      module.createNestMicroservice({ transport: 0, forceConsole: true });

      const consoleLogSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {});
      new Logger('TestContext').log('message');

      expect(consoleLogSpy).toHaveBeenCalledOnce();
    });
  });

  describe('instrument', () => {
    const instrument = { instanceDecorator: (instance: unknown) => instance };

    async function compileWithInstrument() {
      @ModuleDecorator({})
      class TestAppModule {}

      return Test.createTestingModule(
        { imports: [TestAppModule] },
        { instrument },
      ).compile();
    }

    it("should pass the module's instrument to the application", async () => {
      const module = await compileWithInstrument();

      const app: any = module.createNestApplication(createMockAdapter() as any);

      expect(app.appOptions.instrument).toBe(instrument);
    });

    it("should keep the application's own instrument", async () => {
      const module = await compileWithInstrument();
      const own = { instanceDecorator: (instance: unknown) => instance };

      const app: any = module.createNestApplication(
        createMockAdapter() as any,
        { instrument: own },
      );

      expect(app.appOptions.instrument).toBe(own);
    });

    it("should pass the module's instrument to a microservice, without changing its options", async () => {
      await tryLoadPackage('@nestjs/microservices', () => ({
        NestMicroservice: MockNestMicroservice,
      }));
      const module = await compileWithInstrument();
      const options = { transport: 0 };

      const microservice: any = module.createNestMicroservice(options);

      expect(microservice.options).toEqual({ transport: 0, instrument });
      expect(options).toEqual({ transport: 0 });
    });
  });

  describe('createNestApplication', () => {
    it('should create a NestApplication and return a Proxy when given an adapter', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const adapter = createMockAdapter({
        customAdapterProp: 'adapter-value',
      });

      const app: any = module.createNestApplication(adapter as any);

      expect(app.getHttpAdapter).toBeTypeOf('function');
      expect(app.customAdapterProp).toBe('adapter-value');
    });

    it('should call adapter methods on the adapter', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const adapter = createMockAdapter({
        setCustomState(value: string) {
          this.customState = value;
          return value;
        },
      });
      const app: any = module.createNestApplication(adapter as any);

      expect(app.setCustomState('set')).toBe('set');
      expect((adapter as any).customState).toBe('set');
      expect(Object.hasOwn(app, 'customState')).toBe(false);
    });

    it('should keep returning the application from chainable adapter methods', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const adapter = createMockAdapter({
        chainable() {
          return this;
        },
      });
      const app: any = module.createNestApplication(adapter as any);

      expect(app.chainable()).toBe(app);
    });

    it('should apply logger options when provided', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const overrideSpy = vi.spyOn(Logger, 'overrideLogger');

      const adapter = createMockAdapter();
      module.createNestApplication(adapter as any, { logger: false });

      expect(overrideSpy).toHaveBeenCalledOnce();
    });

    it('should keep the testing logger when "logger" is true', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();
      const testingLogger = (Logger as any).staticInstanceRef;

      module.createNestApplication(createMockAdapter() as any, {
        logger: true,
      });

      expect((Logger as any).staticInstanceRef).toBe(testingLogger);
    });

    it('should log through the console when "forceConsole" is true', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      module.createNestApplication(createMockAdapter() as any, {
        forceConsole: true,
      });

      const consoleLogSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {});
      const stdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      new Logger('TestContext').log('message');

      expect(consoleLogSpy).toHaveBeenCalledOnce();
      expect(stdoutWriteSpy).not.toHaveBeenCalled();
    });

    it('should log through the console when "forceConsole" is used with log levels', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      module.createNestApplication(createMockAdapter() as any, {
        logger: ['warn'],
        forceConsole: true,
      });

      const consoleLogSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {});
      const stdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      const logger = new Logger('TestContext');
      logger.warn('message');
      logger.log('hidden');

      expect(consoleLogSpy).toHaveBeenCalledOnce();
      expect(consoleLogSpy.mock.calls[0][0]).toContain('message');
      expect(stdoutWriteSpy).not.toHaveBeenCalled();
    });

    it('should prefer a custom logger over "forceConsole"', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();
      const customLogger = new ConsoleLogger();

      module.createNestApplication(createMockAdapter() as any, {
        logger: customLogger,
        forceConsole: true,
      });

      expect((Logger as any).staticInstanceRef).toBe(customLogger);
    });
  });

  describe('get', () => {
    it('should retrieve providers from the compiled module', async () => {
      @ModuleDecorator({
        providers: [{ provide: 'MY_TOKEN', useValue: 'my-value' }],
      })
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      expect(module.get('MY_TOKEN')).toBe('my-value');
    });
  });

  describe('select', () => {
    it('should allow selecting a module within the tree', async () => {
      @ModuleDecorator({
        providers: [{ provide: 'TOKEN', useValue: 'selected-value' }],
      })
      class ChildModule {}

      @ModuleDecorator({
        imports: [ChildModule],
      })
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      const selected = module.select(ChildModule);
      expect(selected.get('TOKEN')).toBe('selected-value');
    });
  });

  describe('init and close', () => {
    it('should initialize and close without error', async () => {
      @ModuleDecorator({})
      class TestAppModule {}

      const module = await Test.createTestingModule({
        imports: [TestAppModule],
      }).compile();

      await module.init();
      await module.close();
    });
  });
});
