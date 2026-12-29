import {
  Injectable,
  InjectionToken,
  Logger,
  Provider,
  Scope,
} from '@nestjs/common';
import { ContextIdFactory } from '../helpers/context-id-factory.js';
import { NestContainer } from '../injector/container.js';
import { Injector } from '../injector/injector.js';
import { ModuleRef } from '../injector/module-ref.js';
import { UnknownElementException } from '../errors/exceptions/unknown-element.exception.js';
import { InstanceLoader } from '../injector/instance-loader.js';
import { GraphInspector } from '../inspector/graph-inspector.js';
import { NestApplicationContext } from '../nest-application-context.js';

describe('NestApplicationContext', () => {
  class A {}

  async function testHelper(
    injectionKey: InjectionToken,
    scope: Scope,
    additionalProviders: Array<Provider> = [],
  ): Promise<NestApplicationContext> {
    const nestContainer = new NestContainer();
    const injector = new Injector();
    const instanceLoader = new InstanceLoader(
      nestContainer,
      injector,
      new GraphInspector(nestContainer),
    );
    const { moduleRef } = (await nestContainer.addModule(class T {}, []))!;

    nestContainer.addProvider(
      {
        provide: injectionKey,
        useClass: A,
        scope,
      },
      moduleRef.token,
    );

    for (const provider of additionalProviders) {
      nestContainer.addProvider(provider, moduleRef.token);
    }

    nestContainer.addInjectable(
      {
        provide: injectionKey,
        useClass: A,
        scope,
      },
      moduleRef.token,
      'interceptor',
    );

    const modules = nestContainer.getModules();
    await instanceLoader.createInstancesOfDependencies(modules);

    const applicationContext = new NestApplicationContext(nestContainer);
    return applicationContext;
  }

  describe('listenToShutdownSignals', () => {
    // On Windows, process.kill() ends the process instead of calling its
    // signal listeners, so the signal is emitted as a POSIX system delivers it.
    function deliverSignalsToListeners() {
      return vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
        setImmediate(() => process.emit(signal as any, signal as any));
        return true;
      });
    }

    function removeListenersNotIn(
      signal: string,
      baseline: Set<ReturnType<typeof process.listeners>[number]>,
    ) {
      process.listeners(signal).forEach(listener => {
        if (!baseline.has(listener)) {
          process.removeListener(signal, listener);
        }
      });
    }

    it('shutdown process should not be interrupted by another handler', async () => {
      const signal = 'SIGTERM';
      let processUp = true;
      let promisesResolved = false;
      const applicationContext = await testHelper(A, Scope.DEFAULT);
      applicationContext.enableShutdownHooks([signal]);

      const waitProcessDown = new Promise(resolve => {
        const shutdownCleanupRef =
          applicationContext['shutdownCleanupRefs'].get(signal);
        const handler = () => {
          if (
            !process
              .listeners(signal)
              .find(handler => handler == shutdownCleanupRef)
          ) {
            processUp = false;
            process.removeListener(signal, handler);
            resolve(undefined);
          }
          return undefined;
        };
        process.on(signal, handler);
      });

      const killStub = deliverSignalsToListeners();
      // add some third party handler
      const thirdPartyHandler = (signal: NodeJS.Signals) => {
        // do some work
        process.kill(process.pid, signal);
      };
      process.on(signal, thirdPartyHandler);

      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => {
          // run some async code
          await new Promise(resolve => setImmediate(() => resolve(undefined)));
          if (processUp) {
            promisesResolved = true;
          }
        });
      process.kill(process.pid, signal);
      await waitProcessDown;
      process.removeListener(signal, thirdPartyHandler);
      killStub.mockRestore();
      hookStub.mockRestore();
      expect(processUp).toBe(false);
      expect(promisesResolved).toBe(true);
    });

    it('should normalize signals before removing duplicates', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      try {
        applicationContext.enableShutdownHooks(['sigterm', ' SIGTERM ']);

        expect(process.listenerCount(signal)).toBe(listeners.size + 1);

        await applicationContext.close();

        expect(process.listenerCount(signal)).toBe(listeners.size);
      } finally {
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should remove the listener when the same signal is registered by separate calls', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      try {
        applicationContext.enableShutdownHooks([signal]);
        applicationContext.enableShutdownHooks([signal]);

        expect(process.listenerCount(signal)).toBe(listeners.size + 1);

        await applicationContext.close();

        expect(process.listenerCount(signal)).toBe(listeners.size);
      } finally {
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should allow shutdown hooks to be enabled after close', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      try {
        applicationContext.enableShutdownHooks([signal]);
        expect(process.listenerCount(signal)).toBe(listeners.size + 1);

        await applicationContext.close();
        expect(process.listenerCount(signal)).toBe(listeners.size);

        applicationContext.enableShutdownHooks([signal]);

        expect(process.listenerCount(signal)).toBe(listeners.size + 1);

        await applicationContext.close();
        expect(process.listenerCount(signal)).toBe(listeners.size);
      } finally {
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should run shutdown hooks once when a signal arrives during close', async () => {
      // Not SIGTERM: a handler left by an earlier test re-sends SIGTERM through
      // the process.kill stub, which would satisfy the assertion below.
      const signal = 'SIGINT';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);

      let releaseDestroyHook: () => void;
      const destroyHookCalled = new Promise<void>(resolve => {
        releaseDestroyHook = resolve;
      });
      const destroyHookStub = vi
        .spyOn(applicationContext as any, 'callDestroyHook')
        .mockImplementation(async () => {
          releaseDestroyHook();
          await new Promise(resolve => setTimeout(resolve, 10));
        });
      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => undefined);

      try {
        applicationContext.enableShutdownHooks([signal]);
        const cleanup = applicationContext['shutdownCleanupRefs'].get(signal)!;

        // Start a programmatic close, then deliver a signal while the
        // destroy hook of that close is still in flight.
        const closing = applicationContext.close();
        await destroyHookCalled;
        await cleanup(signal);
        await closing;

        expect(destroyHookStub).toHaveBeenCalledTimes(1);
        expect(hookStub).toHaveBeenCalledTimes(1);
        expect(
          processKillStub.mock.calls.filter(([, sent]) => sent === signal),
        ).toEqual([[process.pid, signal]]);
        expect(processExitStub).not.toHaveBeenCalled();
        expect(process.listenerCount(signal)).toBe(listeners.size);
      } finally {
        destroyHookStub.mockRestore();
        hookStub.mockRestore();
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should not get stuck when the shutdown sequence throws', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);
      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockRejectedValueOnce(new Error('shutdown hook failed'))
        .mockImplementation(async () => undefined);

      try {
        applicationContext.enableShutdownHooks([signal]);
        await applicationContext['shutdownCleanupRefs'].get(signal)!(signal);

        expect(processExitStub).toHaveBeenCalledWith(1);

        // The failed cycle must not latch the guard: closing the context
        // afterwards still runs the shutdown sequence.
        await applicationContext.close();

        expect(hookStub).toHaveBeenCalledTimes(2);
        expect(process.listenerCount(signal)).toBe(listeners.size);
      } finally {
        hookStub.mockRestore();
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should allow shutdown hooks to run after being re-enabled', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const applicationContext = await testHelper(A, Scope.DEFAULT);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);
      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => undefined);

      try {
        applicationContext.enableShutdownHooks([signal]);
        await applicationContext['shutdownCleanupRefs'].get(signal)!(signal);

        applicationContext.enableShutdownHooks([signal]);
        await applicationContext['shutdownCleanupRefs'].get(signal)!(signal);

        expect(hookStub).toHaveBeenCalledTimes(2);
        expect(processKillStub).toHaveBeenCalledTimes(2);
      } finally {
        hookStub.mockRestore();
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should remove signal listeners registered by separate calls', async () => {
      const signals = ['SIGTERM', 'SIGINT'];
      const listeners = signals.map(
        signal => new Set(process.listeners(signal)),
      );
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      try {
        applicationContext.enableShutdownHooks([signals[0]]);
        applicationContext.enableShutdownHooks([signals[1]]);

        signals.forEach((signal, index) => {
          expect(process.listenerCount(signal)).toBe(listeners[index].size + 1);
        });

        await applicationContext.close();

        signals.forEach((signal, index) => {
          expect(process.listenerCount(signal)).toBe(listeners[index].size);
        });
      } finally {
        signals.forEach((signal, index) => {
          removeListenersNotIn(signal, listeners[index]);
        });
      }
    });

    it('should run shutdown hooks once across separate registrations', async () => {
      const signals = ['SIGTERM', 'SIGINT'];
      const listeners = signals.map(
        signal => new Set(process.listeners(signal)),
      );
      const applicationContext = await testHelper(A, Scope.DEFAULT);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);
      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => undefined);

      try {
        applicationContext.enableShutdownHooks([signals[0]]);
        applicationContext.enableShutdownHooks([signals[1]]);

        signals.forEach((signal, index) => {
          expect(process.listenerCount(signal)).toBe(listeners[index].size + 1);
        });

        const cleanupHandlers = signals.map(signal =>
          applicationContext['shutdownCleanupRefs'].get(signal),
        );

        await Promise.all([
          cleanupHandlers[0]!(signals[0]),
          cleanupHandlers[1]!(signals[1]),
        ]);

        expect(hookStub).toHaveBeenCalledTimes(1);
        expect(processKillStub).toHaveBeenCalledTimes(1);
        signals.forEach((signal, index) => {
          expect(process.listenerCount(signal)).toBe(listeners[index].size);
        });
      } finally {
        hookStub.mockRestore();
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        signals.forEach((signal, index) => {
          removeListenersNotIn(signal, listeners[index]);
        });
      }
    });

    it('should defer shutdown until all init hooks are resolved', async () => {
      const clock = vi.useFakeTimers({
        toFake: ['setTimeout'],
      });
      const signal = 'SIGTERM';

      const onModuleInitStub = vi.fn();
      const onApplicationShutdownStub = vi.fn();

      // Use global setTimeout wrapped in a Promise so fake timers
      // can intercept it (timers/promises.setTimeout is not fakeable in ESM).
      const delay = (ms: number) =>
        new Promise<void>(resolve => globalThis.setTimeout(resolve, ms));

      class B {
        async onModuleInit() {
          await delay(5000);
          onModuleInitStub();
        }

        async onApplicationShutdown() {
          await delay(1000);
          onApplicationShutdownStub();
        }
      }

      const applicationContext = await testHelper(A, Scope.DEFAULT, [
        { provide: B, useClass: B, scope: Scope.DEFAULT },
      ]);
      applicationContext.enableShutdownHooks([signal]);

      const ignoreProcessSignal = () => {
        // noop to prevent process from exiting
      };
      process.on(signal, ignoreProcessSignal);
      const killStub = deliverSignalsToListeners();

      const deferredShutdown = async () => {
        await delay(1);
        process.kill(process.pid, signal);
      };
      void Promise.all([applicationContext.init(), deferredShutdown()]);

      await vi.advanceTimersByTimeAsync(1);
      expect(onModuleInitStub).not.toHaveBeenCalled();
      expect(onApplicationShutdownStub).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5000);
      expect(onModuleInitStub).toHaveBeenCalled();
      expect(onApplicationShutdownStub).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(onModuleInitStub).toHaveBeenCalled();
      expect(onApplicationShutdownStub).toHaveBeenCalled();

      process.removeListener(signal, ignoreProcessSignal);
      killStub.mockRestore();
      vi.useRealTimers();
    });

    it('should run shutdown hooks when a signal arrives after a failed init', async () => {
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const onApplicationShutdownStub = vi.fn();

      class B {
        onModuleInit() {
          throw new Error('init failed');
        }

        onApplicationShutdown() {
          onApplicationShutdownStub();
        }
      }

      const applicationContext = await testHelper(A, Scope.DEFAULT, [
        { provide: B, useClass: B, scope: Scope.DEFAULT },
      ]);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);

      try {
        applicationContext.enableShutdownHooks([signal]);
        await expect(applicationContext.init()).rejects.toThrow('init failed');
        await applicationContext['shutdownCleanupRefs'].get(signal)!(signal);

        expect(onApplicationShutdownStub).toHaveBeenCalledTimes(1);
        expect(processKillStub).toHaveBeenCalledWith(process.pid, signal);
        expect(processExitStub).not.toHaveBeenCalled();
      } finally {
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should defer shutdown until a failing init settles, then run it', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      const signal = 'SIGTERM';
      const listeners = new Set(process.listeners(signal));
      const onApplicationShutdownStub = vi.fn();
      const delay = (ms: number) =>
        new Promise<void>(resolve => globalThis.setTimeout(resolve, ms));

      class B {
        async onModuleInit() {
          await delay(5000);
          throw new Error('init failed');
        }

        onApplicationShutdown() {
          onApplicationShutdownStub();
        }
      }

      const applicationContext = await testHelper(A, Scope.DEFAULT, [
        { provide: B, useClass: B, scope: Scope.DEFAULT },
      ]);
      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => true);

      try {
        applicationContext.enableShutdownHooks([signal]);
        const initError = applicationContext.init().then(
          () => undefined,
          (error: Error) => error,
        );
        const shutdown =
          applicationContext['shutdownCleanupRefs'].get(signal)!(signal);

        await vi.advanceTimersByTimeAsync(1);
        expect(onApplicationShutdownStub).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5000);
        await shutdown;

        expect((await initError)?.message).toBe('init failed');
        expect(onApplicationShutdownStub).toHaveBeenCalledTimes(1);
        expect(processKillStub).toHaveBeenCalledWith(process.pid, signal);
        expect(processExitStub).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        processKillStub.mockRestore();
        processExitStub.mockRestore();
        removeListenersNotIn(signal, listeners);
      }
    });

    it('should use process.exit when useProcessExit option is enabled', async () => {
      const signal = 'SIGTERM';
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => ({}) as any);

      applicationContext.enableShutdownHooks([signal], {
        useProcessExit: true,
      });

      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => undefined);

      const shutdownCleanupRef =
        applicationContext['shutdownCleanupRefs'].get(signal)!;
      await shutdownCleanupRef(signal);

      expect(processExitStub).toHaveBeenCalledWith(0);
      expect(processKillStub).not.toHaveBeenCalled();

      hookStub.mockRestore();
      processExitStub.mockRestore();
      processKillStub.mockRestore();
    });

    it('should use process.kill when useProcessExit option is not enabled', async () => {
      const signal = 'SIGTERM';
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      const processExitStub = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => ({}) as any);
      const processKillStub = vi
        .spyOn(process, 'kill')
        .mockImplementation(() => ({}) as any);

      applicationContext.enableShutdownHooks([signal]);

      const hookStub = vi
        .spyOn(applicationContext as any, 'callShutdownHook')
        .mockImplementation(async () => undefined);

      const shutdownCleanupRef =
        applicationContext['shutdownCleanupRefs'].get(signal)!;
      await shutdownCleanupRef(signal);

      expect(processKillStub).toHaveBeenCalledWith(process.pid, signal);
      expect(processExitStub).not.toHaveBeenCalled();

      hookStub.mockRestore();
      processExitStub.mockRestore();
      processKillStub.mockRestore();
    });
  });

  describe('close', () => {
    it('should run the shutdown sequence after a failed init', async () => {
      const onModuleDestroyStub = vi.fn();
      const beforeApplicationShutdownStub = vi.fn();
      const onApplicationShutdownStub = vi.fn();

      class B {
        onModuleInit() {
          throw new Error('init failed');
        }

        onModuleDestroy() {
          onModuleDestroyStub();
        }

        beforeApplicationShutdown() {
          beforeApplicationShutdownStub();
        }

        onApplicationShutdown() {
          onApplicationShutdownStub();
        }
      }

      const applicationContext = await testHelper(A, Scope.DEFAULT, [
        { provide: B, useClass: B, scope: Scope.DEFAULT },
      ]);

      await expect(applicationContext.init()).rejects.toThrow('init failed');
      await applicationContext.close();

      expect(onModuleDestroyStub).toHaveBeenCalledTimes(1);
      expect(beforeApplicationShutdownStub).toHaveBeenCalledTimes(1);
      expect(onApplicationShutdownStub).toHaveBeenCalledTimes(1);
    });
  });

  describe('buffered logs', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;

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

    it('should flush them when the initialization fails', async () => {
      class B {
        onModuleInit() {
          throw new Error('init failed');
        }
      }
      const applicationContext = await testHelper(A, Scope.DEFAULT, [
        { provide: B, useClass: B, scope: Scope.DEFAULT },
      ]);

      await expect(applicationContext.init()).rejects.toThrow('init failed');

      expect(printed().some(line => line.includes('buffered message'))).toBe(
        true,
      );
      expect(Logger['isBufferAttached']).toBe(false);
    });

    it('should leave them to "useLogger()" when the initialization succeeds', async () => {
      const applicationContext = await testHelper(A, Scope.DEFAULT);

      await applicationContext.init();

      expect(printed()).toEqual([]);
      expect(Logger['isBufferAttached']).toBe(true);
    });
  });

  describe('instrument', () => {
    it("should decorate providers created by resolve() with the container's instrument", async () => {
      @Injectable({ scope: Scope.REQUEST })
      class RequestService {}

      const decorated = new WeakSet<object>();
      const nestContainer = new NestContainer(undefined, {
        instrument: {
          instanceDecorator: (instance: unknown) => {
            decorated.add(instance as object);
            return instance;
          },
        },
      });
      const { moduleRef } = (await nestContainer.addModule(class T {}, []))!;
      nestContainer.addProvider(RequestService, moduleRef.token);
      await new InstanceLoader(
        nestContainer,
        new Injector(),
        new GraphInspector(nestContainer),
      ).createInstancesOfDependencies(nestContainer.getModules());

      const applicationContext = new NestApplicationContext(nestContainer);
      applicationContext.selectContextModule();

      const instance = await applicationContext.resolve(RequestService);
      expect(instance).toBeInstanceOf(RequestService);
      expect(decorated.has(instance)).toBe(true);
    });
  });

  describe('get', () => {
    describe('when scope = DEFAULT', () => {
      it('should get value with function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.get(key);
        const a2: A = await applicationContext.get(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });

      it('should get value with string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.get(key);
        const a2: A = await applicationContext.get(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });

      it('should get value with symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.get(key);
        const a2: A = await applicationContext.get(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });
    });

    describe('when scope = REQUEST', () => {
      it('should throw error when use function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.REQUEST);

        expect(() => applicationContext.get(key)).toThrow();
      });

      it('should throw error when use string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.REQUEST);

        expect(() => applicationContext.get(key)).toThrow();
      });

      it('should throw error when use symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.REQUEST);

        expect(() => applicationContext.get(key)).toThrow();
      });
    });

    describe('when scope = TRANSIENT', () => {
      it('should throw error when use function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        expect(() => applicationContext.get(key)).toThrow();
      });

      it('should throw error when use string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        expect(() => applicationContext.get(key)).toThrow();
      });

      it('should throw error when use symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        expect(() => applicationContext.get(key)).toThrow();
      });
    });
  });

  describe('resolve', () => {
    it('should reject an unregistered token', async () => {
      const applicationContext = await testHelper(A, Scope.REQUEST);

      await expect(
        applicationContext.resolve('MISSING'),
      ).rejects.toBeInstanceOf(UnknownElementException);
      await expect(
        applicationContext.get(ModuleRef).resolve('MISSING'),
      ).rejects.toBeInstanceOf(UnknownElementException);
    });

    describe.each([Scope.DEFAULT, Scope.REQUEST, Scope.TRANSIENT])(
      'when a factory returns a falsy value with scope = %s',
      scope => {
        it.each([null, undefined, false, 0, '', NaN])(
          'should resolve the registered value %s',
          async value => {
            const token = 'FACTORY_VALUE';
            const factory = vi.fn(() => value);
            const applicationContext = await testHelper(A, scope, [
              { provide: token, useFactory: factory, scope },
            ]);
            const contextId = ContextIdFactory.create();

            await expect(
              applicationContext.resolve(token, contextId),
            ).resolves.toBe(value);
            await expect(
              applicationContext.resolve(token, contextId),
            ).resolves.toBe(value);
            await expect(
              applicationContext.get(ModuleRef).resolve(token, contextId),
            ).resolves.toBe(value);
            expect(factory).toHaveBeenCalledTimes(1);
          },
        );
      },
    );

    describe('when scope = DEFAULT', () => {
      it('should resolve value with function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });

      it('should resolve value with string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });

      it('should resolve value with symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.DEFAULT);

        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).toBe(a2);
      });
    });

    describe('when scope = REQUEST', () => {
      it('should resolve value with function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.REQUEST);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });

      it('should resolve value with string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.REQUEST);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });

      it('should resolve value with symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.REQUEST);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });
    });

    describe('when scope = TRANSIENT', () => {
      it('should resolve value with function injection key', async () => {
        const key = A;
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });

      it('should resolve value with string injection key', async () => {
        const key = 'KEY_A';
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });

      it('should resolve value with symbol injection key', async () => {
        const key = Symbol('KEY_A');
        const applicationContext = await testHelper(key, Scope.TRANSIENT);

        const contextId = ContextIdFactory.create();
        const a1: A = await applicationContext.resolve(key);
        const a2: A = await applicationContext.resolve(key, contextId);
        const a3: A = await applicationContext.resolve(key, contextId);

        expect(a1).toBeInstanceOf(A);
        expect(a2).toBeInstanceOf(A);
        expect(a1).not.toBe(a2);
        expect(a2).toBe(a3);
      });
    });
  });

  describe('implicit request scope via enhancers', () => {
    it('get() should throw when dependency tree is not static (request-scoped enhancer attached)', async () => {
      class Host {}
      @Injectable({ scope: Scope.REQUEST })
      class ReqScopedPipe {}

      const nestContainer = new NestContainer();
      const injector = new Injector();
      const instanceLoader = new InstanceLoader(
        nestContainer,
        injector,
        new GraphInspector(nestContainer),
      );
      const { moduleRef } = (await nestContainer.addModule(class T {}, []))!;

      // Register Host as a controller (matches real-world controller case)
      nestContainer.addController(Host, moduleRef.token);

      // Register a request-scoped injectable and attach it as an enhancer to Host
      // This simulates a method-level pipe/guard/interceptor making Host implicitly request-scoped
      nestContainer.addInjectable(ReqScopedPipe, moduleRef.token, 'pipe', Host);

      const modules = nestContainer.getModules();
      await instanceLoader.createInstancesOfDependencies(modules);

      const appCtx = new NestApplicationContext(nestContainer);

      // With a non-static dependency tree, get() should refuse and instruct to use resolve()
      expect(() => appCtx.get(Host)).toThrow();
    });

    it('resolve() should instantiate when dependency tree is not static (request-scoped enhancer attached)', async () => {
      class Host {}
      @Injectable({ scope: Scope.REQUEST })
      class ReqScopedPipe {}

      const nestContainer = new NestContainer();
      const injector = new Injector();
      const instanceLoader = new InstanceLoader(
        nestContainer,
        injector,
        new GraphInspector(nestContainer),
      );
      const { moduleRef } = (await nestContainer.addModule(class T {}, []))!;

      // Register Host as a controller
      nestContainer.addController(Host, moduleRef.token);

      nestContainer.addInjectable(ReqScopedPipe, moduleRef.token, 'pipe', Host);

      const modules = nestContainer.getModules();
      await instanceLoader.createInstancesOfDependencies(modules);

      const appCtx = new NestApplicationContext(nestContainer);

      const instance = await appCtx.resolve(Host);
      expect(instance).toBeInstanceOf(Host);
    });
  });

  describe('resolve with each: true', () => {
    it('should resolve all default-scoped providers registered under the same token', async () => {
      class Service1 {}
      class Service2 {}
      class Service3 {}
      const TOKEN = 'MULTI_TOKEN';

      const nestContainer = new NestContainer();
      const injector = new Injector();
      const instanceLoader = new InstanceLoader(
        nestContainer,
        injector,
        new GraphInspector(nestContainer),
      );

      // Create three modules, each with a provider under the same token
      const { moduleRef: module1 } = (await nestContainer.addModule(
        class Module1 {},
        [],
      ))!;
      const { moduleRef: module2 } = (await nestContainer.addModule(
        class Module2 {},
        [],
      ))!;
      const { moduleRef: module3 } = (await nestContainer.addModule(
        class Module3 {},
        [],
      ))!;

      nestContainer.addProvider(
        { provide: TOKEN, useClass: Service1 },
        module1.token,
      );
      nestContainer.addProvider(
        { provide: TOKEN, useClass: Service2 },
        module2.token,
      );
      nestContainer.addProvider(
        { provide: TOKEN, useClass: Service3 },
        module3.token,
      );

      const modules = nestContainer.getModules();
      await instanceLoader.createInstancesOfDependencies(modules);

      const appCtx = new NestApplicationContext(nestContainer);

      const instances = await appCtx.resolve(TOKEN, undefined, {
        strict: false,
        each: true,
      });

      expect(instances).toEqual(expect.any(Array));
      expect(instances).toHaveLength(3);
      expect(instances[0]).toBeInstanceOf(Service1);
      expect(instances[1]).toBeInstanceOf(Service2);
      expect(instances[2]).toBeInstanceOf(Service3);
    });
  });

  describe('snapshot bootstrap', () => {
    it('should not eagerly instantiate an unused transient provider', async () => {
      @Injectable({ scope: Scope.TRANSIENT })
      class UnusedTransient {
        static constructorCalls = 0;

        constructor() {
          UnusedTransient.constructorCalls++;
        }
      }

      const nestContainer = new NestContainer();
      const injector = new Injector({
        preview: false,
        snapshot: true,
      });
      const instanceLoader = new InstanceLoader(
        nestContainer,
        injector,
        new GraphInspector(nestContainer),
      );
      const { moduleRef } = (await nestContainer.addModule(class T {}, []))!;

      nestContainer.addProvider(UnusedTransient, moduleRef.token);

      const modules = nestContainer.getModules();
      await instanceLoader.createInstancesOfDependencies(modules);

      expect(UnusedTransient.constructorCalls).toBe(0);

      const appCtx = new NestApplicationContext(nestContainer, {
        snapshot: true,
      });
      const instance = await appCtx.resolve(UnusedTransient);

      expect(instance).toBeInstanceOf(UnusedTransient);
      expect(UnusedTransient.constructorCalls).toBe(1);
    });
  });

  describe('assertNotInPreviewMode', () => {
    it('should throw and log a descriptive error in preview mode', () => {
      const context = new NestApplicationContext(new NestContainer(), {
        preview: true,
      });
      const errorSpy = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const message =
        'Calling the "listen()" method in preview mode is not supported.';

      expect(() => (context as any).assertNotInPreviewMode('listen')).toThrow(
        message,
      );
      expect(errorSpy).toHaveBeenCalledWith(message);
      errorSpy.mockRestore();
    });

    it('should not throw when preview mode is disabled', () => {
      const context = new NestApplicationContext(new NestContainer(), {});

      expect(() =>
        (context as any).assertNotInPreviewMode('listen'),
      ).not.toThrow();
    });
  });
});
