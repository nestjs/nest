import { Injectable, Scope, UseFilters, VersioningType } from '@nestjs/common';
import { RouteInfoPathExtractor } from '@nestjs/core/middleware/route-info-path-extractor.js';
import { Controller } from '../../../common/decorators/core/controller.decorator.js';
import { RequestMapping } from '../../../common/decorators/http/request-mapping.decorator.js';
import { RequestMethod } from '../../../common/enums/request-method.enum.js';
import { NestMiddleware } from '../../../common/interfaces/middleware/nest-middleware.interface.js';
import { ApplicationConfig } from '../../application-config.js';
import { InvalidMiddlewareException } from '../../errors/exceptions/invalid-middleware.exception.js';
import { RuntimeException } from '../../errors/exceptions/runtime.exception.js';
import { NestContainer } from '../../injector/container.js';
import { Injector } from '../../injector/injector.js';
import { InstanceWrapper } from '../../injector/instance-wrapper.js';
import { Module } from '../../injector/module.js';
import { GraphInspector } from '../../inspector/graph-inspector.js';
import { MiddlewareBuilder } from '../../middleware/builder.js';
import { MiddlewareContainer } from '../../middleware/container.js';
import { MiddlewareModule } from '../../middleware/middleware-module.js';
import { mapToExcludeRoute } from '../../middleware/utils.js';
import { RouterExceptionFilters } from '../../router/router-exception-filters.js';
import { NoopHttpAdapter } from '../utils/noop-adapter.js';

describe('MiddlewareModule', () => {
  let middlewareModule: MiddlewareModule;
  let graphInspector: GraphInspector;

  @Controller('test')
  class BasicController {}

  @Controller('test')
  class BaseController {
    @RequestMapping({ path: 'test' })
    public getTest() {}

    @RequestMapping({ path: 'another', method: RequestMethod.DELETE })
    public getAnother() {}
  }

  @Injectable()
  class TestMiddleware implements NestMiddleware {
    public use(req, res, next) {}
  }

  beforeEach(() => {
    const container = new NestContainer();
    const appConfig = new ApplicationConfig();
    graphInspector = new GraphInspector(container);
    middlewareModule = new MiddlewareModule();
    middlewareModule['routerExceptionFilter'] = new RouterExceptionFilters(
      new NestContainer(),
      appConfig,
      new NoopHttpAdapter({}),
    );
    middlewareModule['routeInfoPathExtractor'] = new RouteInfoPathExtractor(
      appConfig,
    );
    middlewareModule['routerExceptionFilter'] = new RouterExceptionFilters(
      container,
      appConfig,
      new NoopHttpAdapter({}),
    );
    middlewareModule['graphInspector'] = graphInspector;
  });

  describe('loadConfiguration', () => {
    it('should call "configure" method if method is implemented', async () => {
      const stubContainer = new NestContainer();
      stubContainer
        .getModules()
        .set('Test', new Module(class {}, stubContainer));

      const configureSpy = vi.fn();
      const mockModule = {
        instance: {
          configure: configureSpy,
        },
      };

      (middlewareModule as any).container = stubContainer;
      await middlewareModule.loadConfiguration(
        new MiddlewareContainer(stubContainer),
        mockModule as any,
        'Test',
      );

      expect(configureSpy).toHaveBeenCalledOnce();
      expect(configureSpy).toHaveBeenCalledWith(
        new MiddlewareBuilder(
          (middlewareModule as any).routesMapper,
          undefined!,
          new RouteInfoPathExtractor(new ApplicationConfig()),
        ),
      );
    });
  });

  describe('resolveMiddleware', () => {
    it('should keep the configurations in the order of the modules when a "configure" method awaits', async () => {
      const stubContainer = new NestContainer();
      const modules = stubContainer.getModules();
      const addModule = (name: string, configure: () => unknown) => {
        const moduleRef = new Module(class {}, stubContainer);
        vi.spyOn(moduleRef, 'instance', 'get').mockReturnValue({ configure });
        modules.set(name, moduleRef);
      };
      addModule('First', () => new Promise(resolve => setTimeout(resolve, 5)));
      addModule('Second', () => undefined);
      addModule('Third', async () => undefined);

      const middlewareContainer = new MiddlewareContainer(stubContainer);
      (middlewareModule as any).container = stubContainer;
      (middlewareModule as any).resolver = { resolveInstances: vi.fn() };
      await middlewareModule.resolveMiddleware(middlewareContainer, modules);

      expect([...middlewareContainer.getConfigurations().keys()]).toEqual([
        'First',
        'Second',
        'Third',
      ]);
    });
  });

  describe('registerRouteMiddleware', () => {
    class TestModule {}

    let nestContainer: NestContainer;

    beforeEach(() => {
      nestContainer = new NestContainer();
      nestContainer
        .getModules()
        .set('Test', new Module(TestModule, nestContainer));
    });
    it('should throw "RuntimeException" exception when middleware is not stored in container', async () => {
      const route = { path: 'Test' };
      const configuration = {
        middleware: [TestMiddleware],
        forRoutes: [BaseController],
      };
      const useSpy = vi.fn();
      const app = { use: useSpy };

      middlewareModule['container'] = nestContainer;

      await expect(
        middlewareModule.registerRouteMiddleware(
          new MiddlewareContainer(nestContainer),
          route as any,
          configuration,
          'Test',
          app,
        ),
      ).rejects.toThrow(RuntimeException);
    });

    it('should throw "InvalidMiddlewareException" exception when middleware does not have "use" method', async () => {
      @Injectable()
      class InvalidMiddleware {}

      const route = { path: 'Test' };
      const configuration = {
        middleware: [InvalidMiddleware],
        forRoutes: [BaseController],
      };

      const useSpy = vi.fn();
      const app = { use: useSpy };

      const container = new MiddlewareContainer(nestContainer);
      const moduleKey = 'Test';
      container.insertConfig([configuration], moduleKey);

      const instance = new InvalidMiddleware();
      container.getMiddlewareCollection(moduleKey).set('InvalidMiddleware', {
        metatype: InvalidMiddleware,
        instance,
      } as any);

      middlewareModule['container'] = nestContainer;

      await expect(
        middlewareModule.registerRouteMiddleware(
          container,
          route as any,
          configuration,
          moduleKey,
          app,
        ),
      ).rejects.toThrow(InvalidMiddlewareException);
    });

    it('should mount middleware when is stored in container', async () => {
      const route = 'testPath';
      const configuration = {
        middleware: [TestMiddleware],
        forRoutes: ['test', BasicController, BaseController],
      };

      const createMiddlewareFactoryStub = vi
        .fn()
        .mockImplementation(() => () => null);
      const app = {
        createMiddlewareFactory: createMiddlewareFactoryStub,
      };

      const stubContainer = new NestContainer();
      stubContainer
        .getModules()
        .set('Test', new Module(TestModule, stubContainer));

      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      container.insertConfig([configuration], moduleKey);

      const instance = new TestMiddleware();
      container.getMiddlewareCollection(moduleKey).set(
        TestMiddleware,
        new InstanceWrapper({
          metatype: TestMiddleware,
          instance,
        }),
      );
      vi.spyOn(stubContainer, 'getModuleByKey').mockImplementation(
        () => new Module(class {}, stubContainer),
      );
      middlewareModule['container'] = stubContainer;

      await middlewareModule.registerRouteMiddleware(
        container,
        { path: route, method: RequestMethod.ALL },
        configuration,
        moduleKey,
        app,
      );
      expect(createMiddlewareFactoryStub).toHaveBeenCalledOnce();
    });

    it('should mount the middleware on each path, the root path first, and run it once for a request', async () => {
      const appConfig = new ApplicationConfig();
      appConfig.setGlobalPrefix('api');
      appConfig.setGlobalPrefixOptions({ exclude: mapToExcludeRoute(['/']) });
      middlewareModule['routeInfoPathExtractor'] = new RouteInfoPathExtractor(
        appConfig,
      );
      const configuration = {
        middleware: [TestMiddleware],
        forRoutes: ['*'],
      };

      const router = vi.fn();
      const app = {
        createMiddlewareFactory: vi.fn().mockResolvedValue(router),
      };

      const stubContainer = new NestContainer();
      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      stubContainer
        .getModules()
        .set(moduleKey, new Module(TestModule, stubContainer));
      container.insertConfig([configuration], moduleKey);

      const instance = new TestMiddleware();
      const useSpy = vi.spyOn(instance, 'use');
      container.getMiddlewareCollection(moduleKey).set(
        TestMiddleware,
        new InstanceWrapper({
          metatype: TestMiddleware,
          instance,
        }),
      );
      middlewareModule['container'] = stubContainer;

      await middlewareModule.registerRouteMiddleware(
        container,
        { path: '*', method: RequestMethod.ALL },
        configuration,
        moduleKey,
        app,
      );
      expect(router.mock.calls.map(([path]) => path)).toEqual([
        '/',
        '/api$',
        '/api/*',
      ]);

      const req = {};
      const next = vi.fn();
      for (const [, handler] of router.mock.calls) {
        await handler(req, {}, next);
      }
      expect(useSpy).toHaveBeenCalledOnce();
      expect(next).toHaveBeenCalledTimes(2);
    });

    it('should run the middleware once for the routes that differ only in their version', async () => {
      const appConfig = new ApplicationConfig();
      // The request asks for both versions, so either route may serve it
      appConfig.enableVersioning({
        type: VersioningType.CUSTOM,
        extractor: () => ['2', '1'],
      });
      middlewareModule['routeInfoPathExtractor'] = new RouteInfoPathExtractor(
        appConfig,
      );
      const configuration = {
        middleware: [TestMiddleware],
        forRoutes: [
          { path: 'test', method: RequestMethod.GET, version: '1' },
          { path: 'test', method: RequestMethod.GET, version: '2' },
        ],
      };

      const router = vi.fn();
      const app = {
        createMiddlewareFactory: vi.fn().mockResolvedValue(router),
        getRequestMethod: vi.fn().mockReturnValue('GET'),
      };

      const stubContainer = new NestContainer();
      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      stubContainer
        .getModules()
        .set(moduleKey, new Module(TestModule, stubContainer));
      container.insertConfig([configuration], moduleKey);

      const instance = new TestMiddleware();
      const useSpy = vi.spyOn(instance, 'use');
      container.getMiddlewareCollection(moduleKey).set(
        TestMiddleware,
        new InstanceWrapper({
          metatype: TestMiddleware,
          instance,
        }),
      );
      middlewareModule['container'] = stubContainer;

      await middlewareModule.registerMiddlewareConfig(
        container,
        configuration,
        moduleKey,
        app,
      );
      // Both are mounted on the path, as the version is not part of it
      expect(router.mock.calls.map(([path]) => path)).toEqual([
        '/test',
        '/test',
      ]);

      const request = {};
      const next = vi.fn();
      for (const [, handler] of router.mock.calls) {
        await handler(request, {}, next);
      }
      expect(useSpy).toHaveBeenCalledOnce();
      // The second route passes the request on
      expect(next).toHaveBeenCalledOnce();
    });

    it('should mount a transient middleware and the middleware listed after it', async () => {
      @Injectable({ scope: Scope.TRANSIENT })
      class TransientMiddleware implements NestMiddleware {
        public use(req, res, next) {}
      }

      @Injectable()
      class AnotherMiddleware implements NestMiddleware {
        public use(req, res, next) {}
      }

      const route = 'testPath';
      const configuration = {
        middleware: [TestMiddleware, TransientMiddleware, AnotherMiddleware],
        forRoutes: ['test'],
      };

      const createMiddlewareFactoryStub = vi
        .fn()
        .mockImplementation(() => () => null);
      const app = {
        createMiddlewareFactory: createMiddlewareFactoryStub,
      };

      const stubContainer = new NestContainer();
      stubContainer
        .getModules()
        .set('Test', new Module(TestModule, stubContainer));

      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      container.insertConfig([configuration], moduleKey);

      const testWrapper = new InstanceWrapper({
        metatype: TestMiddleware,
        instance: new TestMiddleware(),
      });
      const transientWrapper = new InstanceWrapper({
        metatype: TransientMiddleware,
        instance: new TransientMiddleware(),
        scope: Scope.TRANSIENT,
      });
      const anotherWrapper = new InstanceWrapper({
        metatype: AnotherMiddleware,
        instance: new AnotherMiddleware(),
      });
      const collection = container.getMiddlewareCollection(moduleKey);
      collection.set(TestMiddleware, testWrapper);
      collection.set(TransientMiddleware, transientWrapper);
      collection.set(AnotherMiddleware, anotherWrapper);
      vi.spyOn(stubContainer, 'getModuleByKey').mockImplementation(
        () => new Module(class {}, stubContainer),
      );
      middlewareModule['container'] = stubContainer;

      const insertClassNodeSpy = vi.spyOn(graphInspector, 'insertClassNode');
      const insertEntrypointDefinitionSpy = vi.spyOn(
        graphInspector,
        'insertEntrypointDefinition',
      );

      await middlewareModule.registerRouteMiddleware(
        container,
        { path: route, method: RequestMethod.ALL },
        configuration,
        moduleKey,
        app,
      );

      expect(createMiddlewareFactoryStub).toHaveBeenCalledTimes(3);
      expect(
        insertEntrypointDefinitionSpy.mock.calls.map(([, id]) => id),
      ).toEqual([testWrapper.id, transientWrapper.id, anotherWrapper.id]);
      expect(
        insertClassNodeSpy.mock.calls.map(([, wrapper]) => wrapper.id),
      ).toEqual([testWrapper.id, transientWrapper.id, anotherWrapper.id]);
    });

    it('should insert the expected middleware definition', async () => {
      const route = 'testPath';
      const configuration = {
        middleware: [TestMiddleware],
        forRoutes: ['test', BasicController, BaseController],
      };
      const instance = new TestMiddleware();
      const instanceWrapper = new InstanceWrapper({
        metatype: TestMiddleware,
        instance,
        name: TestMiddleware.name,
      });
      const createMiddlewareFactoryStub = vi
        .fn()
        .mockImplementation(() => () => null);
      const app = {
        createMiddlewareFactory: createMiddlewareFactoryStub,
      };

      const stubContainer = new NestContainer();
      stubContainer
        .getModules()
        .set('Test', new Module(TestModule, stubContainer));
      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      container.insertConfig([configuration], moduleKey);
      container
        .getMiddlewareCollection(moduleKey)
        .set(TestMiddleware, instanceWrapper);
      vi.spyOn(stubContainer, 'getModuleByKey').mockImplementation(
        () => new Module(class {}, stubContainer),
      );
      middlewareModule['container'] = stubContainer;

      const insertEntrypointDefinitionSpy = vi.spyOn(
        graphInspector,
        'insertEntrypointDefinition',
      );

      await middlewareModule.registerRouteMiddleware(
        container,
        { path: route, method: RequestMethod.ALL },
        configuration,
        moduleKey,
        app,
      );

      expect(createMiddlewareFactoryStub).toHaveBeenCalledOnce();
      expect(insertEntrypointDefinitionSpy).toHaveBeenCalledWith(
        {
          type: 'middleware',
          methodName: 'use',
          className: instanceWrapper.name,
          classNodeId: instanceWrapper.id,
          metadata: {
            key: route,
            path: route,
            requestMethod: 'ALL',
            version: undefined,
          } as any,
        },
        expect.any(String),
      );
    });

    it('should warn once that filter classes bound to a middleware are not applied', async () => {
      class LoggingFilter {
        catch() {}
      }
      class ClassLevelFilter {
        catch() {}
      }
      @UseFilters(ClassLevelFilter)
      class FilteredMiddleware implements NestMiddleware {
        @UseFilters(LoggingFilter, { catch() {} })
        public use(req, res, next) {}
      }
      @UseFilters({ catch() {} })
      class InstanceFilteredMiddleware implements NestMiddleware {
        public use(req, res, next) {}
      }
      const configuration = {
        middleware: [FilteredMiddleware, InstanceFilteredMiddleware],
        forRoutes: ['test'],
      };
      const app = {
        createMiddlewareFactory: () => () => undefined,
      };
      const stubContainer = new NestContainer();
      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      stubContainer
        .getModules()
        .set(moduleKey, new Module(TestModule, stubContainer));
      container.insertConfig([configuration], moduleKey);
      const collection = container.getMiddlewareCollection(moduleKey);
      collection.set(
        FilteredMiddleware,
        new InstanceWrapper({
          metatype: FilteredMiddleware,
          instance: new FilteredMiddleware(),
        }),
      );
      collection.set(
        InstanceFilteredMiddleware,
        new InstanceWrapper({
          metatype: InstanceFilteredMiddleware,
          instance: new InstanceFilteredMiddleware(),
        }),
      );
      middlewareModule['container'] = stubContainer;
      const warnSpy = vi
        .spyOn(middlewareModule['logger'], 'warn')
        .mockImplementation(() => {});

      for (const path of ['test', 'other']) {
        await middlewareModule.registerRouteMiddleware(
          container,
          { path, method: RequestMethod.ALL },
          configuration,
          moduleKey,
          app,
        );
      }

      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy.mock.calls[0][0]).toContain(
        '"ClassLevelFilter", "LoggingFilter" bound to the "FilteredMiddleware" middleware',
      );
    });

    it('should delegate errors to the filters of the middleware that inherits "use"', async () => {
      class BaseMiddleware implements NestMiddleware {
        public use(req, res, next) {}
      }
      class FirstMiddleware extends BaseMiddleware {}
      class SecondMiddleware extends BaseMiddleware {}

      const configuration = {
        middleware: [FirstMiddleware, SecondMiddleware],
        forRoutes: ['test'],
      };
      const handlers: Function[] = [];
      const app = {
        createMiddlewareFactory: () => (path: string, handler: Function) =>
          handlers.push(handler),
      };

      const stubContainer = new NestContainer();
      stubContainer
        .getModules()
        .set('Test', new Module(TestModule, stubContainer));

      const container = new MiddlewareContainer(stubContainer);
      const moduleKey = 'Test';
      container.insertConfig([configuration], moduleKey);

      const firstWrapper = new InstanceWrapper({
        metatype: FirstMiddleware,
        instance: new FirstMiddleware(),
        scope: Scope.REQUEST,
      });
      const secondWrapper = new InstanceWrapper({
        metatype: SecondMiddleware,
        instance: new SecondMiddleware(),
        scope: Scope.REQUEST,
      });
      const collection = container.getMiddlewareCollection(moduleKey);
      collection.set(FirstMiddleware, firstWrapper);
      collection.set(SecondMiddleware, secondWrapper);
      vi.spyOn(stubContainer, 'getModuleByKey').mockImplementation(
        () => new Module(class {}, stubContainer),
      );
      vi.spyOn(stubContainer, 'registerRequestProvider').mockImplementation(
        () => undefined,
      );
      middlewareModule['container'] = stubContainer;

      const injector = new Injector();
      vi.spyOn(injector, 'loadPerContext').mockRejectedValue(new Error());
      middlewareModule['injector'] = injector;

      const firstExceptionsHandler = { next: vi.fn() };
      const secondExceptionsHandler = { next: vi.fn() };
      vi.spyOn(
        middlewareModule['routerExceptionFilter'],
        'create',
      ).mockImplementation(
        instance =>
          (instance === firstWrapper.instance
            ? firstExceptionsHandler
            : secondExceptionsHandler) as any,
      );

      await middlewareModule.registerRouteMiddleware(
        container,
        { path: 'test', method: RequestMethod.ALL },
        configuration,
        moduleKey,
        app,
      );
      const [firstHandler, secondHandler] = handlers;
      await firstHandler({}, null, null);
      await secondHandler({}, null, null);

      expect(firstExceptionsHandler.next).toHaveBeenCalledOnce();
      expect(secondExceptionsHandler.next).toHaveBeenCalledOnce();
    });
  });
});
