import { Logger, RequestMethod } from '@nestjs/common';
import { loadPackage } from '@nestjs/common/utils/load-package.util.js';
import * as microservicesPackage from '@nestjs/microservices';
import { MicroserviceOptions } from '@nestjs/microservices';
import { once } from 'events';
import { readFileSync } from 'fs';
import { createServer } from 'http';
import { createServer as createHttpsServer } from 'https';
import { connect } from 'net';
import { fileURLToPath } from 'url';
import { connect as tlsConnect } from 'tls';
import { ApplicationConfig } from '../application-config.js';
import { MESSAGES } from '../constants.js';
import { CookieSigner } from '../helpers/cookies/cookie-signer.js';
import { NestContainer } from '../injector/container.js';
import { GraphInspector } from '../inspector/graph-inspector.js';
import { NestApplication } from '../nest-application.js';
import { mapToExcludeRoute } from './../middleware/utils.js';
import { NoopHttpAdapter } from './utils/noop-adapter.js';

describe('NestApplication', () => {
  beforeAll(async () => {
    // Pre-populate the package cache so that connectMicroservice()
    // can synchronously retrieve @nestjs/microservices via loadPackageCached.
    // Use the already-imported module to avoid a slow dynamic import() on CI.
    await loadPackage(
      '@nestjs/microservices',
      'NestApplication tests',
      () => microservicesPackage,
    );
  });

  describe('cookies option', () => {
    const createApp = (cookies?: { secret?: string | string[] }) => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const httpAdapter = new NoopHttpAdapter({});
      new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        { cookies },
      );
      return { applicationConfig, httpAdapter };
    };

    it('should share one signer between the config and the http adapter', () => {
      const { applicationConfig, httpAdapter } = createApp({
        secret: ['new', 'old'],
      });
      const signer = applicationConfig.getCookieSigner();
      expect(signer).toBeInstanceOf(CookieSigner);
      expect((httpAdapter as any).cookieSigner).toBe(signer);
    });

    it('should not create a signer without a secret', () => {
      expect(createApp().applicationConfig.getCookieSigner()).toBeUndefined();
      expect(createApp({}).applicationConfig.getCookieSigner()).toBeUndefined();
    });

    it('should reject an empty secret', () => {
      expect(() => createApp({ secret: '' })).toThrow(TypeError);
      expect(() => createApp({ secret: [] })).toThrow(TypeError);
      expect(() => createApp({ secret: ['new', ''] })).toThrow(TypeError);
    });

    it('should not require the http adapter to accept a signer', () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const httpAdapter = Object.assign(new NoopHttpAdapter({}), {
        setCookieSigner: undefined,
      });
      new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        { cookies: { secret: 'secret' } },
      );
      expect(applicationConfig.getCookieSigner()).toBeInstanceOf(CookieSigner);
    });
  });

  describe('Hybrid Application', () => {
    class Interceptor {
      public intercept(context, next) {
        return next();
      }
    }
    it('default should use new ApplicationConfig', async () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      instance.useGlobalInterceptors(new Interceptor());
      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
      );
      expect((instance as any).config.getGlobalInterceptors().length).toBe(1);
      expect(
        (microservice as any).applicationConfig.getGlobalInterceptors().length,
      ).toBe(0);
    });
    it('should inherit existing ApplicationConfig', async () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      instance.useGlobalInterceptors(new Interceptor());
      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
        { inheritAppConfig: true },
      );
      expect((instance as any).config.getGlobalInterceptors().length).toBe(1);
      expect(
        (microservice as any).applicationConfig.getGlobalInterceptors().length,
      ).toBe(1);
    });

    it('should immediately initialize microservice by default', async () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );

      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
        {},
      );

      expect((microservice as any).isInitialized).toBe(true);
      expect((microservice as any).wasInitHookCalled).toBe(true);
    });

    it('should defer microservice initialization when deferInitialization is true', async () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );

      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
        { deferInitialization: true },
      );

      expect((microservice as any).isInitialized).toBe(false);
      expect((microservice as any).wasInitHookCalled).toBe(false);
    });

    it('should not let a deferred microservice bind the gateways', async () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );

      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
        { deferInitialization: true },
      );
      const socketModule = { register: vi.fn() };
      (microservice as any).socketModule = socketModule;

      await (microservice as any).registerModules();
      expect(socketModule.register).not.toHaveBeenCalled();
    });
  });
  describe('Global Prefix', () => {
    it('should get correct global prefix options', () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        new NoopHttpAdapter({}),
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      const excludeRoute = ['foo', { path: 'bar', method: RequestMethod.GET }];
      instance.setGlobalPrefix('api', {
        exclude: excludeRoute,
      });
      expect(applicationConfig.getGlobalPrefixOptions()).toEqual({
        exclude: mapToExcludeRoute(excludeRoute),
      });
    });
  });
  describe('Double initialization', () => {
    it('should initialize application only once', async () => {
      const noopHttpAdapter = new NoopHttpAdapter({});
      (noopHttpAdapter as any).init = vi.fn();

      const applicationConfig = new ApplicationConfig();

      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(noopHttpAdapter);

      const instance = new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );

      await instance.init();
      await instance.init();

      expect((noopHttpAdapter as any).init).toHaveBeenCalledOnce();
    });
  });
  describe('init', () => {
    const createInstance = (noopHttpAdapter = new NoopHttpAdapter({})) => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(noopHttpAdapter);
      return new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
    };

    it('should make the gateways turn clients away until the lifecycle hooks have completed', async () => {
      const instance = createInstance();
      const calls: string[] = [];
      (instance as any).socketModule = {
        rejectClients: () => calls.push('rejectClients'),
        register: () => calls.push('register'),
        acceptClients: () => calls.push('acceptClients'),
      };
      vi.spyOn(instance as any, 'callInitHook').mockImplementation(
        async () => void calls.push('callInitHook'),
      );
      vi.spyOn(instance as any, 'callBootstrapHook').mockImplementation(
        async () => void calls.push('callBootstrapHook'),
      );

      await instance.init();
      expect(calls).toEqual([
        'rejectClients',
        'register',
        'callInitHook',
        'callBootstrapHook',
        'acceptClients',
      ]);
    });

    it('should keep turning clients away when a lifecycle hook fails', async () => {
      const instance = createInstance();
      const socketModule = {
        rejectClients: vi.fn(),
        register: vi.fn(),
        acceptClients: vi.fn(),
      };
      (instance as any).socketModule = socketModule;
      vi.spyOn(instance as any, 'callInitHook').mockRejectedValue(
        new Error('onModuleInit failed'),
      );

      await expect(instance.init()).rejects.toThrow('onModuleInit failed');
      expect(socketModule.rejectClients).toHaveBeenCalledOnce();
      expect(socketModule.acceptClients).not.toHaveBeenCalled();
    });

    it('should initialize only once when init() is called concurrently', async () => {
      const instance = createInstance();
      const httpAdapter = (instance as any).httpAdapter;
      httpAdapter.init = vi.fn(
        () => new Promise<void>(resolve => setImmediate(resolve)),
      );
      const initHookSpy = vi
        .spyOn(instance as any, 'callInitHook')
        .mockResolvedValue(undefined);
      const bootstrapHookSpy = vi
        .spyOn(instance as any, 'callBootstrapHook')
        .mockResolvedValue(undefined);

      await Promise.all([instance.init(), instance.init()]);

      expect(httpAdapter.init).toHaveBeenCalledOnce();
      expect(initHookSpy).toHaveBeenCalledOnce();
      expect(bootstrapHookSpy).toHaveBeenCalledOnce();
    });

    it('should reject every concurrent init() call when initialization fails', async () => {
      const instance = createInstance();
      const initHookSpy = vi
        .spyOn(instance as any, 'callInitHook')
        .mockRejectedValue(new Error('init failed'));

      const results = await Promise.allSettled([
        instance.init(),
        instance.init(),
      ]);

      expect(results.map(({ status }) => status)).toEqual([
        'rejected',
        'rejected',
      ]);
      expect(initHookSpy).toHaveBeenCalledOnce();
    });

    it('should not deadlock when an init hook awaits close()', async () => {
      const instance = createInstance();
      vi.spyOn(instance as any, 'callInitHook').mockImplementation(() =>
        instance.close(),
      );

      await expect(instance.init()).resolves.toBe(instance);
    });

    it('should cancel a pending listen when an init hook closes the app', async () => {
      const server = createServer();
      const adapter = new NoopHttpAdapter(server);
      adapter.setHttpServer(server);
      const instance = createInstance(adapter);
      const listen = vi.spyOn(adapter, 'listen');
      vi.spyOn(instance as any, 'callInitHook').mockImplementation(() =>
        instance.close(),
      );

      try {
        await expect(instance.listen(0, '127.0.0.1')).rejects.toThrow(
          'Application closed during initialization',
        );
        expect(listen).not.toHaveBeenCalled();

        await instance.listen(0, '127.0.0.1');
        expect(server.listening).toBe(true);
      } finally {
        server.close();
      }
    });

    it('should finish shutdown hooks before rejecting a pending listen', async () => {
      const instance = createInstance();
      const events: string[] = [];
      let finishInit!: () => void;
      vi.spyOn(instance as any, 'callInitHook').mockImplementation(
        () => new Promise<void>(resolve => (finishInit = resolve)),
      );
      vi.spyOn(instance as any, 'callShutdownHook').mockImplementation(
        async () => {
          finishInit();
          await new Promise(resolve => setImmediate(resolve));
          events.push('shutdown');
        },
      );

      const listening = instance.listen(0).catch(error => {
        events.push('rejected');
        expect(error.message).toBe('Application closed during initialization');
      });
      await vi.waitFor(() => expect(finishInit).toBeDefined());
      await instance.close();
      await listening;

      expect(events).toEqual(['shutdown', 'rejected']);
    });

    it('should allow retrying init() after a failed initialization', async () => {
      const instance = createInstance();
      const initHookSpy = vi
        .spyOn(instance as any, 'callInitHook')
        .mockRejectedValueOnce(new Error('transient init error'))
        .mockResolvedValueOnce(undefined);

      await expect(instance.init()).rejects.toThrow('transient init error');
      await expect(instance.init()).resolves.toBe(instance);
      expect(initHookSpy).toHaveBeenCalledTimes(2);
    });
  });
  describe('close', () => {
    it('should close the connected microservices while the HTTP server waits for its requests', async () => {
      const httpAdapter = new NoopHttpAdapter({});
      let finishRequests!: () => void;
      httpAdapter.close = () =>
        new Promise<void>(resolve => (finishRequests = resolve));

      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
      );
      const closeMicroservice = vi
        .spyOn(microservice, 'close')
        .mockResolvedValue(undefined);

      const closed = (instance as any).dispose();
      await new Promise(resolve => setImmediate(resolve));

      expect(closeMicroservice).toHaveBeenCalledOnce();
      finishRequests();
      await closed;
    });

    it('should close the connected microservices while the gateways are closing', async () => {
      const httpAdapter = new NoopHttpAdapter({});
      const closeHttpAdapter = vi.spyOn(httpAdapter, 'close');
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      let finishGateways!: () => void;
      (instance as any).socketModule = {
        close: () => new Promise<void>(resolve => (finishGateways = resolve)),
      };
      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
      );
      const closeMicroservice = vi
        .spyOn(microservice, 'close')
        .mockResolvedValue(undefined);

      const closed = (instance as any).dispose();
      await new Promise(resolve => setImmediate(resolve));

      expect(closeMicroservice).toHaveBeenCalledOnce();
      expect(closeHttpAdapter).not.toHaveBeenCalled();
      finishGateways();
      await closed;
      expect(closeHttpAdapter).toHaveBeenCalledOnce();
    });

    it('should close the clients between the gateways and the HTTP server, and wait for the connected microservices', async () => {
      const calls: string[] = [];
      const httpAdapter = new NoopHttpAdapter({});
      httpAdapter.close = () => calls.push('http');
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instance = new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      (instance as any).socketModule = {
        close: async () => calls.push('gateways'),
      };
      (instance as any).microservicesModule = {
        close: async () => calls.push('clients'),
      };
      const microservice = instance.connectMicroservice<MicroserviceOptions>(
        {},
      );
      let finishMicroservice!: () => void;
      vi.spyOn(microservice, 'close').mockReturnValue(
        new Promise<void>(resolve => (finishMicroservice = resolve)),
      );

      const closed = (instance as any)
        .dispose()
        .then(() => calls.push('disposed'));
      await new Promise(resolve => setImmediate(resolve));

      expect(calls).toEqual(['gateways', 'clients', 'http']);
      finishMicroservice();
      await closed;
      expect(calls).toHaveLength(4);
    });

    it.each([
      ['a longer one', 72_000, 1_000],
      ['a shorter one', 100, 100],
      ['a disabled one', 0, 1_000],
      ['a server without one', undefined, undefined],
      ['return503OnClosing', 72_000, 72_000, true],
    ])(
      'should only adjust the keepAliveTimeout once the shutdown hooks have run (%s)',
      async (_, keepAliveTimeout, expected, return503OnClosing = false) => {
        const server = Object.assign(createServer(), { keepAliveTimeout });
        const httpAdapter = new NoopHttpAdapter(server);
        httpAdapter.setHttpServer(server);
        const timeouts: Array<number | undefined> = [];
        httpAdapter.close = async () => timeouts.push(server.keepAliveTimeout);

        const applicationConfig = new ApplicationConfig();
        const container = new NestContainer(applicationConfig);
        container.setHttpAdapter(httpAdapter);
        const instance = new NestApplication(
          container,
          httpAdapter,
          applicationConfig,
          new GraphInspector(container),
          { return503OnClosing },
        );
        vi.spyOn(instance as any, 'callBeforeShutdownHook').mockImplementation(
          async () => timeouts.push(server.keepAliveTimeout),
        );

        await instance.close();

        expect(timeouts).toEqual([keepAliveTimeout, expected]);
      },
    );

    const readTlsFile = (name: string) =>
      readFileSync(
        fileURLToPath(
          new URL(
            `../../../integration/microservices/src/tcp-tls/${name}`,
            import.meta.url,
          ),
        ),
      );

    it.each([
      ['http', () => createServer(), 'connection', connect],
      [
        'https',
        () =>
          createHttpsServer({
            key: readTlsFile('privkey.pem'),
            cert: readTlsFile('ca.cert.pem'),
          }),
        'secureConnection',
        (port: number, host: string) =>
          tlsConnect({ port, host, rejectUnauthorized: false }),
      ],
    ])(
      'should not wait for a connection that has not sent a request (%s)',
      async (_, createHttpServer, connectionEvent, connectTo) => {
        const server = createHttpServer();
        const httpAdapter = new NoopHttpAdapter(server);
        httpAdapter.setHttpServer(server);
        httpAdapter.close = () => new Promise(resolve => server.close(resolve));

        const applicationConfig = new ApplicationConfig();
        const container = new NestContainer(applicationConfig);
        container.setHttpAdapter(httpAdapter);
        const instance = new NestApplication(
          container,
          httpAdapter,
          applicationConfig,
          new GraphInspector(container),
          {},
        );
        await instance.listen(0, '127.0.0.1');
        const connected = once(server, connectionEvent);
        const client = connectTo(server.address().port, '127.0.0.1');
        client.on('error', () => {});

        try {
          await connected;
          await instance.close();
          await vi.waitFor(() => expect(instance['connections'].size).toBe(0));
        } finally {
          client.destroy();
        }
      },
    );

    it('should reset the listening state', async () => {
      const server = createServer();
      const httpAdapter = new NoopHttpAdapter(server);
      httpAdapter.setHttpServer(server);
      httpAdapter.close = () => new Promise(resolve => server.close(resolve));

      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(httpAdapter);
      const instance = new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      await instance.listen(0, '127.0.0.1');

      await instance.close();

      expect(container.getHttpAdapterHostRef().listening).toBe(false);
      await expect(instance.getUrl()).rejects.toBe(MESSAGES.CALL_LISTEN_FIRST);
    });
  });
  describe('buffered logs', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;

    const createApp = (options: { autoFlushLogs?: boolean } = {}) => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const httpAdapter = new NoopHttpAdapter({});
      container.setHttpAdapter(httpAdapter);
      return new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        options,
      );
    };

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      Logger.attachBuffer();
      new Logger('Bootstrap').log('buffered message');
    });

    afterEach(() => {
      Logger.detachBuffer();
      Logger['logBuffer'] = [];
      processStdoutWriteSpy.mockRestore();
    });

    const printed = () =>
      processStdoutWriteSpy.mock.calls.map(([chunk]) => String(chunk));

    it('should flush them when the application is initialized', async () => {
      const app = createApp();
      expect(printed()).toEqual([]);

      await app.init();

      expect(printed().some(line => line.includes('buffered message'))).toBe(
        true,
      );
      expect(Logger['isBufferAttached']).toBe(false);
    });

    it('should not flush them on init when "autoFlushLogs" is false', async () => {
      const app = createApp({ autoFlushLogs: false });

      await app.init();

      expect(printed()).toEqual([]);
      expect(Logger['isBufferAttached']).toBe(true);
    });

    it('should flush them when the initialization fails', async () => {
      const app = createApp();
      vi.spyOn(app as any, 'callInitHook').mockRejectedValue(
        new Error('init failed'),
      );

      await expect(app.init()).rejects.toThrow('init failed');

      expect(printed().some(line => line.includes('buffered message'))).toBe(
        true,
      );
      expect(Logger['isBufferAttached']).toBe(false);
    });

    it('should not flush them on a failed init when "autoFlushLogs" is false', async () => {
      const app = createApp({ autoFlushLogs: false });
      vi.spyOn(app as any, 'callInitHook').mockRejectedValue(
        new Error('init failed'),
      );

      await expect(app.init()).rejects.toThrow('init failed');

      expect(printed()).toEqual([]);
      expect(Logger['isBufferAttached']).toBe(true);
    });
  });

  describe('use', () => {
    it('should decorate function middleware before passing it to the http adapter', () => {
      const useSpy = vi.fn();
      const noopHttpAdapter = new NoopHttpAdapter({
        use: useSpy,
      });
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const decoratedMiddleware = vi.fn();
      const instanceDecorator = vi.fn().mockReturnValue(decoratedMiddleware);

      const instance = new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {
          instrument: {
            instanceDecorator,
          },
        },
      );
      const middleware = vi.fn();

      instance.use('/test', middleware);

      expect(instanceDecorator).toHaveBeenCalledExactlyOnceWith(middleware);
      expect(useSpy).toHaveBeenCalledExactlyOnceWith(
        '/test',
        decoratedMiddleware,
      );
    });

    it('should fall back to the original middleware when the decorator returns a non-function', () => {
      const useSpy = vi.fn();
      const noopHttpAdapter = new NoopHttpAdapter({
        use: useSpy,
      });
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instanceDecorator = vi.fn().mockReturnValue(undefined);

      const instance = new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {
          instrument: {
            instanceDecorator,
          },
        },
      );
      const middleware = vi.fn();

      instance.use('/test', middleware);

      expect(instanceDecorator).toHaveBeenCalledExactlyOnceWith(middleware);
      expect(useSpy).toHaveBeenCalledExactlyOnceWith('/test', middleware);
    });

    it('should preserve arity for single-argument use() calls', () => {
      const useSpy = vi.fn();
      const noopHttpAdapter = new NoopHttpAdapter({
        use: useSpy,
      });
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const decoratedMiddleware = vi.fn();
      const instanceDecorator = vi.fn().mockReturnValue(decoratedMiddleware);

      const instance = new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {
          instrument: {
            instanceDecorator,
          },
        },
      );
      const middleware = vi.fn();

      instance.use(middleware);

      // A trailing `undefined` handler would make Express 5's router throw
      expect(useSpy).toHaveBeenCalledExactlyOnceWith(decoratedMiddleware);
    });

    it('should fall back to the original middleware when the decorator throws', () => {
      const useSpy = vi.fn();
      const noopHttpAdapter = new NoopHttpAdapter({
        use: useSpy,
      });
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const instanceDecorator = vi.fn().mockImplementation(() => {
        throw new Error('cannot inspect');
      });

      const instance = new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {
          instrument: {
            instanceDecorator,
          },
        },
      );
      const middleware = vi.fn();

      instance.use('/test', middleware);

      expect(useSpy).toHaveBeenCalledExactlyOnceWith('/test', middleware);
    });
  });
  describe('useWebSocketAdapter', () => {
    function createInstance(): NestApplication {
      const noopHttpAdapter = new NoopHttpAdapter({});
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(noopHttpAdapter);
      return new NestApplication(
        container,
        noopHttpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
    }

    it('should not warn when called before WS module registration', () => {
      const instance = createInstance();
      const warnSpy = vi.spyOn((instance as any).logger, 'warn');

      instance.useWebSocketAdapter({} as any);

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('should warn when called after WS module registration', async () => {
      const instance = createInstance();
      (instance as any).socketModule = { register: vi.fn() };
      await instance.registerWsModule();
      const warnSpy = vi.spyOn((instance as any).logger, 'warn');

      instance.useWebSocketAdapter({} as any);

      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy.mock.calls[0]?.[0]).toMatch(
        /useWebSocketAdapter\(\) was called after WebSocket gateways were already initialized/,
      );
    });

    it('should still set the adapter on ApplicationConfig even when called too late', async () => {
      const instance = createInstance();
      (instance as any).socketModule = { register: vi.fn() };
      await instance.registerWsModule();
      const adapter = { create: () => undefined } as any;

      instance.useWebSocketAdapter(adapter);

      expect((instance as any).config.getIoAdapter()).toBe(adapter);
    });
  });
  describe('settings that init() applies to the routes', () => {
    const createInstance = () => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      const httpAdapter = new NoopHttpAdapter({});
      container.setHttpAdapter(httpAdapter);
      const instance = new NestApplication(
        container,
        httpAdapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
      const warnSpy = vi
        .spyOn((instance as any).logger, 'warn')
        .mockImplementation(() => {});
      return { instance, warnSpy };
    };

    const settings: [string, (instance: NestApplication) => unknown][] = [
      ['setGlobalPrefix', instance => instance.setGlobalPrefix('api')],
      ['enableVersioning', instance => instance.enableVersioning()],
      [
        'useGlobalFilters',
        instance => instance.useGlobalFilters({ catch: vi.fn() }),
      ],
      [
        'useGlobalPipes',
        instance => instance.useGlobalPipes({ transform: vi.fn() }),
      ],
      [
        'useGlobalGuards',
        instance => instance.useGlobalGuards({ canActivate: vi.fn() }),
      ],
      [
        'useGlobalInterceptors',
        instance => instance.useGlobalInterceptors({ intercept: vi.fn() }),
      ],
    ];

    it.each(settings)(
      'should not warn when %s() is called before init()',
      async (_, call) => {
        const { instance, warnSpy } = createInstance();

        call(instance);
        await instance.init();

        expect(warnSpy).not.toHaveBeenCalled();
      },
    );

    it.each(settings)(
      'should warn when %s() is called after init()',
      async (name, call) => {
        const { instance, warnSpy } = createInstance();
        await instance.init();

        call(instance);

        expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
          `app.${name}() was called after the application was initialized, so it may not take effect on the routes that are already registered. Call it before app.init() / app.listen().`,
        );
      },
    );
  });
  describe('enableCsrfProtection', () => {
    const createApp = (adapter: any) => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(adapter);
      return new NestApplication(
        container,
        adapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
    };
    const createAdapter = () => {
      const adapter = new NoopHttpAdapter({});
      adapter.getRequestMethod = (req: any) => req.method;
      adapter.getRequestUrl = (req: any) => req.url;
      return adapter;
    };
    const crossSitePost = (url: string) => ({
      method: 'POST',
      url,
      headers: { host: 'a.example', 'sec-fetch-site': 'cross-site' },
    });

    it('should register one security hook that runs the check', () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);

      expect(app.enableCsrfProtection()).toBe(app);
      expect(spy).toHaveBeenCalledOnce();

      const hook = spy.mock.calls[0][0];
      const response = { setHeader: vi.fn(), removeHeader: vi.fn() };
      expect(hook(crossSitePost('/items'), response)).toBeInstanceOf(Error);
      expect(
        hook(
          { ...crossSitePost('/items'), headers: { 'sec-fetch-site': 'none' } },
          response,
        ),
      ).toBeUndefined();
      expect(response.setHeader).not.toHaveBeenCalled();
    });

    it('should resolve exclusions at init, with the final global prefix', async () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);

      app.enableCsrfProtection({ exclude: ['hooks'] });
      app.setGlobalPrefix('api');
      const hook = spy.mock.calls[0][0];
      const response = { setHeader: vi.fn(), removeHeader: vi.fn() };
      expect(hook(crossSitePost('/api/hooks'), response)).toBeInstanceOf(Error);

      await app.init();
      expect(hook(crossSitePost('/api/hooks'), response)).toBeUndefined();
      expect(hook(crossSitePost('/hooks'), response)).toBeInstanceOf(Error);
      expect(hook(crossSitePost('/api/items'), response)).toBeInstanceOf(Error);
    });

    it('should throw when called after init', async () => {
      const adapter = createAdapter();
      const spy = vi.spyOn(adapter, 'registerSecurityHook');
      const app = createApp(adapter);
      await app.init();

      expect(() => app.enableCsrfProtection()).toThrow(
        /must be called before app.init\(\)/,
      );
      expect(spy).not.toHaveBeenCalled();
    });

    it('should throw when called twice', () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);
      app.enableCsrfProtection();

      expect(() => app.enableCsrfProtection()).toThrow(/only be called once/);
      expect(spy).toHaveBeenCalledOnce();
    });

    it('should validate options when called, without consuming the call', () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);

      expect(() =>
        app.enableCsrfProtection({ trustedOrigins: ['https://a.example/'] }),
      ).toThrow(/Invalid trusted origin/);
      expect(spy).not.toHaveBeenCalled();
      expect(() => app.enableCsrfProtection()).not.toThrow();
      expect(spy).toHaveBeenCalledOnce();
    });

    it('should throw when the adapter does not support it', () => {
      const adapter = createAdapter();
      (adapter as any).registerSecurityHook = undefined;
      const app = createApp(adapter);

      expect(() => app.enableCsrfProtection()).toThrow(
        'Your HTTP Adapter does not support `.enableCsrfProtection()`.',
      );
    });
  });
  describe('useSecurityHeaders', () => {
    const createApp = (adapter: any) => {
      const applicationConfig = new ApplicationConfig();
      const container = new NestContainer(applicationConfig);
      container.setHttpAdapter(adapter);
      return new NestApplication(
        container,
        adapter,
        applicationConfig,
        new GraphInspector(container),
        {},
      );
    };
    const createAdapter = () => {
      const adapter = new NoopHttpAdapter({});
      adapter.getRequestMethod = (req: any) => req.method;
      adapter.getRequestUrl = (req: any) => req.url;
      return adapter;
    };
    const createResponse = () => {
      const headers = new Map<string, string>([['X-Powered-By', 'Express']]);
      return {
        headers,
        setHeader: (name: string, value: string) => headers.set(name, value),
        removeHeader: (name: string) => headers.delete(name),
      };
    };

    it('should register a security hook that writes the headers', () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);

      expect(app.useSecurityHeaders({ xFrameOptions: false })).toBe(app);
      expect(spy).toHaveBeenCalledOnce();

      const response = createResponse();
      expect(spy.mock.calls[0][0]({ method: 'GET' }, response)).toBeUndefined();
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
      expect(response.headers.has('X-Frame-Options')).toBe(false);
      expect(response.headers.has('X-Powered-By')).toBe(false);
    });

    it('should disable the "x-powered-by" setting unless xPoweredBy is false', () => {
      const adapter = Object.assign(createAdapter(), { disable: vi.fn() });
      vi.spyOn(adapter, 'registerSecurityHook').mockReturnValue(undefined);
      createApp(adapter).useSecurityHeaders();
      expect(adapter.disable).toHaveBeenCalledExactlyOnceWith('x-powered-by');

      const other = Object.assign(createAdapter(), { disable: vi.fn() });
      vi.spyOn(other, 'registerSecurityHook').mockReturnValue(undefined);
      createApp(other).useSecurityHeaders({ xPoweredBy: false });
      expect(other.disable).not.toHaveBeenCalled();
    });

    it.each([
      ['useSecurityHeaders() first', ['headers', 'csrf']],
      ['enableCsrfProtection() first', ['csrf', 'headers']],
    ])(
      'should share one hook with enableCsrfProtection(), writing the headers before a rejection (%s)',
      (_title, order) => {
        const adapter = createAdapter();
        const spy = vi
          .spyOn(adapter, 'registerSecurityHook')
          .mockReturnValue(undefined);
        const app = createApp(adapter);
        for (const feature of order) {
          feature === 'headers'
            ? app.useSecurityHeaders()
            : app.enableCsrfProtection();
        }
        expect(spy).toHaveBeenCalledOnce();

        const response = createResponse();
        const error = spy.mock.calls[0][0](
          {
            method: 'POST',
            url: '/items',
            headers: { 'sec-fetch-site': 'cross-site' },
          },
          response,
        );
        expect(error).toBeInstanceOf(Error);
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      },
    );

    it('should validate options when called, without consuming the call', () => {
      const adapter = createAdapter();
      const spy = vi
        .spyOn(adapter, 'registerSecurityHook')
        .mockReturnValue(undefined);
      const app = createApp(adapter);

      expect(() =>
        app.useSecurityHeaders({
          contentSecurityPolicy: { directives: { scriptSrc: "'self'; x" } },
        }),
      ).toThrow(/Content-Security-Policy/);
      expect(spy).not.toHaveBeenCalled();
      expect(() => app.useSecurityHeaders()).not.toThrow();
      expect(spy).toHaveBeenCalledOnce();
    });

    it('should throw when called after init or twice', async () => {
      const adapter = createAdapter();
      vi.spyOn(adapter, 'registerSecurityHook').mockReturnValue(undefined);
      const app = createApp(adapter);
      app.useSecurityHeaders();
      expect(() => app.useSecurityHeaders()).toThrow(/only be called once/);

      const other = createApp(createAdapter());
      await other.init();
      expect(() => other.useSecurityHeaders()).toThrow(
        /must be called before app.init\(\)/,
      );
    });

    it('should throw when the adapter does not support it', () => {
      const adapter = createAdapter();
      (adapter as any).registerSecurityHook = undefined;
      const app = createApp(adapter);

      expect(() => app.useSecurityHeaders()).toThrow(
        'Your HTTP Adapter does not support `.useSecurityHeaders()`.',
      );
    });
  });
});
