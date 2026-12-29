import { Metadata } from '@grpc/grpc-js';
import { Logger } from '@nestjs/common';
import { join } from 'path';
import { EventEmitter } from 'events';
import { Duplex, Writable } from 'stream';
import {
  BehaviorSubject,
  concat,
  EMPTY,
  firstValueFrom,
  from,
  lastValueFrom,
  NEVER,
  Observable,
  of,
  ReplaySubject,
  Subject,
  toArray,
  throwError,
} from 'rxjs';
import { ignoreElements, map, mergeAll, tap } from 'rxjs/operators';
import { InvalidGrpcPackageException } from '../../errors/invalid-grpc-package.exception.js';
import { InvalidProtoDefinitionException } from '../../errors/invalid-proto-definition.exception.js';
import {
  GrpcMethodStreamingType,
  GrpcStatus,
  GrpcStreamMethod,
} from '../../index.js';
import { ServerGrpc } from '../../server/index.js';
import { isUndefined } from '@nestjs/common/internal';
import { objectToMap } from './utils/object-to-map.js';

const CANCELLED_EVENT = 'cancelled';

const internalError = {
  code: GrpcStatus.INTERNAL,
  details: 'Internal server error',
};

class NoopLogger extends Logger {
  log(message: any, context?: string): void {}
  error(message: any, trace?: string, context?: string): void {}
  warn(message: any, context?: string): void {}
}

describe('ServerGrpc', () => {
  let server: ServerGrpc;
  let untypedServer: any;
  let serverMulti: ServerGrpc;

  beforeEach(() => {
    server = new ServerGrpc({
      protoPath: join(import.meta.dirname, './test.proto'),
      package: 'test',
    });
    untypedServer = server as any;

    serverMulti = new ServerGrpc({
      protoPath: ['test.proto', 'test2.proto'],
      package: ['test', 'test2'],
      loader: {
        includeDirs: [join(import.meta.dirname, '.')],
      },
    });
  });

  describe('listen', () => {
    let callback: ReturnType<typeof vi.fn>;
    let bindEventsStub: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      callback = vi.fn();
      bindEventsStub = vi
        .spyOn(server, 'bindEvents')
        .mockImplementation(() => ({}) as any);
    });

    it('should call "bindEvents"', async () => {
      await server.listen(callback);
      await server.close();
      expect(bindEventsStub).toHaveBeenCalled();
    });
    it('should call callback', async () => {
      await server.listen(callback);
      await server.close();
      expect(callback).toHaveBeenCalled();
    });
    it('should shut the new server down when closed while creating it', async () => {
      let resolveClient!: (value: any) => void;
      const pendingClient = { forceShutdown: vi.fn() };
      vi.spyOn(server, 'createClient').mockImplementation(
        () =>
          new Promise(resolve => {
            resolveClient = resolve;
          }),
      );
      const startSpy = vi.spyOn(server, 'start');

      const listenPromise = server.listen(callback);
      await server.close();
      resolveClient(pendingClient);
      await listenPromise;

      expect(pendingClient.forceShutdown).toHaveBeenCalledOnce();
      expect(startSpy).not.toHaveBeenCalled();
      expect(untypedServer.grpcClient).toBeUndefined();
      expect(callback).toHaveBeenCalledExactlyOnceWith(
        new Error('Connection closed'),
      );
    });
    describe('when "start" throws an exception', () => {
      it('should call callback with a thrown error as an argument', async () => {
        const error = new Error('random error');

        const callbackSpy = vi.fn();
        vi.spyOn(server, 'createClient').mockImplementation(async () => null);

        vi.spyOn(server, 'start').mockImplementation(() => {
          throw error;
        });
        await server.listen(callbackSpy);
        expect(callbackSpy).toHaveBeenCalledWith(error);
      });
    });
  });

  describe('listen (multiple proto)', () => {
    let callback: ReturnType<typeof vi.fn>;
    let bindEventsStub: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      callback = vi.fn();
      bindEventsStub = vi
        .spyOn(serverMulti, 'bindEvents')
        .mockImplementation(() => ({}) as any);
    });

    it('should call "bindEvents"', async () => {
      await serverMulti.listen(callback);
      await serverMulti.close();
      expect(bindEventsStub).toHaveBeenCalled();
    });
    it('should call callback', async () => {
      await serverMulti.listen(callback);
      await serverMulti.close();
      expect(callback).toHaveBeenCalled();
    });
  });

  describe('bindEvents', () => {
    beforeEach(() => {
      vi.spyOn(server, 'loadProto').mockImplementation(() => ({}));
    });
    describe('when package does not exist', () => {
      it('should throw "InvalidGrpcPackageException"', async () => {
        vi.spyOn(server, 'lookupPackage').mockImplementation(() => null);
        untypedServer.logger = new NoopLogger();
        await expect(server.bindEvents()).rejects.toBeInstanceOf(
          InvalidGrpcPackageException,
        );
      });
    });
    describe('when package exist', () => {
      it('should call "addService"', async () => {
        const serviceNames = [
          {
            name: 'test',
            service: true,
          },
          {
            name: 'test2',
            service: true,
          },
        ];
        vi.spyOn(server, 'lookupPackage').mockImplementation(() => ({
          test: { service: true },
          test2: { service: true },
        }));
        vi.spyOn(server, 'getServiceNames').mockImplementation(
          () => serviceNames,
        );
        untypedServer.grpcClient = { addService: vi.fn() };

        await server.bindEvents();
        expect(untypedServer.grpcClient.addService).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('bindEvents (multiple proto)', () => {
    beforeEach(() => {
      vi.spyOn(serverMulti, 'loadProto').mockImplementation(() => ({}));
    });
    describe('when package does not exist', () => {
      it('should throw "InvalidGrpcPackageException"', async () => {
        vi.spyOn(serverMulti, 'lookupPackage').mockImplementation(() => null);
        (serverMulti as any).logger = new NoopLogger();
        await expect(serverMulti.bindEvents()).rejects.toBeInstanceOf(
          InvalidGrpcPackageException,
        );
      });
    });
    describe('when package exist', () => {
      it('should call "addService"', async () => {
        const serviceNames = [
          {
            name: 'test',
            service: true,
          },
        ];
        vi.spyOn(serverMulti, 'lookupPackage').mockImplementation(() => ({
          test: { service: true },
        }));
        vi.spyOn(serverMulti, 'getServiceNames').mockImplementation(
          () => serviceNames,
        );

        (serverMulti as any).grpcClient = { addService: vi.fn() };

        await serverMulti.bindEvents();
        expect(
          (serverMulti as any).grpcClient.addService,
        ).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('getServiceNames', () => {
    it('should return filtered object keys', () => {
      const obj = {
        key: { service: true },
        key2: { service: true },
        key3: { service: false },
      };
      const expected = [
        {
          name: 'key',
          service: { service: true },
        },
        {
          name: 'key2',
          service: { service: true },
        },
      ];
      expect(server.getServiceNames(obj)).toEqual(expected);
    });
  });

  describe('createService', () => {
    it('should call "createServiceMethod"', async () => {
      const handlers = objectToMap({
        test: null,
        test2: () => ({}),
      });
      vi.spyOn(server, 'createPattern')
        .mockReturnValueOnce('test')
        .mockReturnValueOnce('test2');

      const spy = vi
        .spyOn(server, 'createServiceMethod')
        .mockImplementation(() => ({}) as any);
      untypedServer.messageHandlers = handlers;
      await server.createService(
        {
          prototype: { test: true, test2: true },
        },
        'name',
      );
      expect(spy).toHaveBeenCalledOnce();
    });
    describe('when RX streaming', () => {
      it('should call "createPattern" with proper arguments', async () => {
        const handlers = objectToMap({
          test2: {
            requestStream: true,
          },
        });
        const createPatternStub = vi
          .spyOn(server, 'createPattern')
          .mockReturnValueOnce('test2');

        vi.spyOn(server, 'createServiceMethod').mockImplementation(
          () => ({}) as any,
        );
        untypedServer.messageHandlers = handlers;
        await server.createService(
          {
            prototype: {
              test2: {
                requestStream: true,
              },
            },
          },
          'name',
        );
        expect(createPatternStub).toHaveBeenCalledWith(
          'name',
          'test2',
          GrpcMethodStreamingType.RX_STREAMING,
        );
      });
    });
    describe('when pass through streaming', () => {
      it('should call "createPattern" with proper arguments', async () => {
        const handlers = objectToMap({
          test2: {
            requestStream: true,
          },
        });
        const createPatternStub = vi
          .spyOn(server, 'createPattern')
          .mockReturnValueOnce('_invalid')
          .mockReturnValueOnce('_invalid')
          .mockReturnValueOnce('test2');

        vi.spyOn(server, 'createServiceMethod').mockImplementation(
          () => ({}) as any,
        );
        untypedServer.messageHandlers = handlers;
        await server.createService(
          {
            prototype: {
              test2: {
                requestStream: true,
              },
            },
          },
          'name',
        );
        expect(createPatternStub).toHaveBeenCalledWith(
          'name',
          'test2',
          GrpcMethodStreamingType.PT_STREAMING,
        );
      });
    });
  });

  describe('getMessageHandler', () => {
    it('should return handler when service name specified', () => {
      const testPattern = server.createPattern(
        'test',
        'TestMethod',
        GrpcMethodStreamingType.NO_STREAMING,
      );
      const handlers = new Map([[testPattern, () => ({})]]);
      untypedServer.messageHandlers = handlers;

      expect(
        server.getMessageHandler(
          'test',
          'TestMethod',
          GrpcMethodStreamingType.NO_STREAMING,
          {},
        ),
      ).not.toBeUndefined();
    });
    it('should return handler when package name specified with service name', () => {
      const testPattern = server.createPattern(
        'package.example.test',
        'TestMethod',
        GrpcMethodStreamingType.NO_STREAMING,
      );
      const handlers = new Map([[testPattern, () => ({})]]);
      untypedServer.messageHandlers = handlers;

      expect(
        server.getMessageHandler(
          'test',
          'TestMethod',
          GrpcMethodStreamingType.NO_STREAMING,
          {
            path: '/package.example.test/TestMethod',
          },
        ),
      ).not.toBeUndefined();
    });

    it('should return undefined when method name is unknown', () => {
      const testPattern = server.createPattern(
        'package.example.test',
        'unknown',
        GrpcMethodStreamingType.NO_STREAMING,
      );
      const handlers = new Map([[testPattern, () => ({})]]);
      untypedServer.messageHandlers = handlers;

      expect(
        server.getMessageHandler(
          'test',
          'TestMethod',
          GrpcMethodStreamingType.NO_STREAMING,
          {
            path: '/package.example.test/TestMethod',
          },
        ),
      ).toBeUndefined();
    });
  });

  describe('createPattern', () => {
    it('should return pattern', () => {
      const service = 'test';
      const method = 'method';
      expect(
        server.createPattern(
          service,
          method,
          GrpcMethodStreamingType.NO_STREAMING,
        ),
      ).toEqual(
        JSON.stringify({
          service,
          rpc: method,
          streaming: GrpcMethodStreamingType.NO_STREAMING,
        }),
      );
    });
  });

  describe('createServiceMethod', () => {
    describe('when a processing hook throws', () => {
      const hookError = new Error('hook failed');
      let loggerErrorSpy: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        loggerErrorSpy = vi
          .spyOn(untypedServer.logger, 'error')
          .mockImplementation(() => {});
      });

      it.each([
        ['unary', false, GrpcMethodStreamingType.NO_STREAMING],
        ['client streaming', true, GrpcMethodStreamingType.RX_STREAMING],
        ['pass-through stream', true, GrpcMethodStreamingType.PT_STREAMING],
      ])(
        'should fail a %s call with an internal error before the handler runs',
        async (_, requestStream, streamType) => {
          server.setOnProcessingStartHook(() => {
            throw hookError;
          });
          const handler = vi.fn();
          const callback = vi.fn();
          const call = Object.assign(new EventEmitter(), { request: {} });

          await expect(
            server.createServiceMethod(
              handler,
              { requestStream, responseStream: false },
              streamType,
            )(call, callback),
          ).resolves.toBeUndefined();

          expect(handler).not.toHaveBeenCalled();
          expect(callback).toHaveBeenCalledExactlyOnceWith(
            { code: GrpcStatus.INTERNAL, details: 'Internal server error' },
            null,
          );
          expect(loggerErrorSpy).toHaveBeenCalledWith(hookError);
        },
      );

      it('should fail a response stream with an internal error', async () => {
        server.setOnProcessingStartHook(async () => {
          throw hookError;
        });
        const call = Object.assign(new EventEmitter(), {
          request: {},
          writableEnded: false,
        });
        const errors: unknown[] = [];
        call.on('error', err => errors.push(err));

        await server.createServiceMethod(
          vi.fn(),
          { responseStream: true },
          GrpcMethodStreamingType.NO_STREAMING,
        )(call, vi.fn());

        expect(errors).toEqual([
          { code: GrpcStatus.INTERNAL, details: 'Internal server error' },
        ]);
      });

      it('should only log the error of an end hook once the call is answered', async () => {
        server.setOnProcessingEndHook(() => {
          throw hookError;
        });
        const callback = vi.fn();
        const call = Object.assign(new EventEmitter(), { request: {} });

        await server.createServiceMethod(
          async () => 'response',
          { requestStream: false, responseStream: false },
          GrpcMethodStreamingType.NO_STREAMING,
        )(call, callback);
        await new Promise(resolve => setImmediate(resolve));

        expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'response');
      });
    });
    describe('when method is a response stream', () => {
      it('should call "createStreamServiceMethod"', () => {
        const cln = vi.fn();
        const spy = vi.spyOn(server, 'createStreamServiceMethod');
        server.createServiceMethod(
          cln,
          { responseStream: true } as any,
          GrpcMethodStreamingType.NO_STREAMING,
        );

        expect(spy).toHaveBeenCalled();
      });
    });
    describe('when method is not a response stream', () => {
      it('should call "createUnaryServiceMethod"', () => {
        const cln = vi.fn();
        const spy = vi.spyOn(server, 'createUnaryServiceMethod');
        server.createServiceMethod(
          cln,
          { responseStream: false } as any,
          GrpcMethodStreamingType.NO_STREAMING,
        );

        expect(spy).toHaveBeenCalled();
      });
    });
    describe('when request is a stream', () => {
      describe('when stream type is RX_STREAMING', () => {
        it('should call "createRequestStreamMethod"', () => {
          const cln = vi.fn();
          const spy = vi.spyOn(server, 'createRequestStreamMethod');
          server.createServiceMethod(
            cln,
            { requestStream: true } as any,
            GrpcMethodStreamingType.RX_STREAMING,
          );

          expect(spy).toHaveBeenCalled();
        });
      });
      describe('when stream type is PT_STREAMING', () => {
        it('should call "createStreamCallMethod"', () => {
          const cln = vi.fn();
          const spy = vi.spyOn(server, 'createStreamCallMethod');
          server.createServiceMethod(
            cln,
            { requestStream: true } as any,
            GrpcMethodStreamingType.PT_STREAMING,
          );

          expect(spy).toHaveBeenCalled();
        });
      });
    });
  });

  describe('createStreamServiceMethod', () => {
    it('should return function', () => {
      const fn = server.createStreamServiceMethod(vi.fn());
      expect(fn).toBeTypeOf('function');
    });

    it('should log what the teardown of the stream throws when the call is cancelled', async () => {
      const loggerErrorSpy = vi
        .spyOn(untypedServer.logger, 'error')
        .mockImplementation(() => {});
      const call = Object.assign(new EventEmitter(), {
        request: {},
        cancelled: false,
        write: vi.fn(() => true),
        end: vi.fn(),
      });
      const done = server.createStreamServiceMethod(
        () =>
          new Observable(() => () => {
            throw new Error('teardown failed');
          }),
      )(call, vi.fn());
      await new Promise(resolve => setImmediate(resolve));

      // grpc-js emits it from process.nextTick, where nothing would catch it
      expect(() => call.emit('cancelled')).not.toThrow();
      await done;

      expect(loggerErrorSpy).toHaveBeenCalledOnce();
      expect(call.end).toHaveBeenCalledOnce();
    });

    describe('on call', () => {
      it('should call native method', async () => {
        const call = {
          write: vi.fn(() => true),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        };
        const callback = vi.fn();
        const native = vi.fn();

        await server.createStreamServiceMethod(native)(call, callback);
        expect(native).toHaveBeenCalled();
        expect(call.on).toHaveBeenCalledWith('cancelled', expect.any(Function));
        expect(call.off).toHaveBeenCalledWith(
          'cancelled',
          expect.any(Function),
        );
      });

      it('should handle error thrown in handler', async () => {
        const call = {
          write: vi.fn(() => true),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
          emit: vi.fn(),
        };

        const callback = vi.fn();
        const error = new Error('handler threw');
        const native = vi.fn(() => throwError(() => error));

        // implicit assertion that this will never throw when call.emit emits an error event
        await server.createStreamServiceMethod(native)(call, callback);
        expect(native).toHaveBeenCalled();
        expect(call.emit).toHaveBeenCalledWith('error', error);
        expect(call.end).toHaveBeenCalled();
      });

      it(`should close the result observable when receiving an 'cancelled' event from the client`, async () => {
        const et = new EventTarget();
        const cancel = () => et.dispatchEvent(new Event('cancelled'));

        const written: any[] = [];
        const call = {
          write: vi.fn((value: any) => {
            written.push(value);
            return true;
          }),
          end: vi.fn(() => written.push('end')),
          on: vi.fn((name, cb) => {
            et.addEventListener(name, cb);
          }),
          off: vi.fn((name, cb) => {
            et.removeEventListener(name, cb);
          }),
        };

        const result$ = new Subject<number>();
        const resolvedObservable = Promise.resolve(result$);
        const callback = vi.fn();
        const native = vi.fn().mockReturnValue(resolvedObservable);

        const result = server.createStreamServiceMethod(native)(call, callback);

        await resolvedObservable;

        result$.next(1);
        expect(written).toEqual([1]);
        result$.next(2);
        expect(written).toEqual([1, 2]);
        result$.next(3);
        expect(written).toEqual([1, 2, 3]);
        cancel();
        result$.next(4);
        expect(written).toEqual([1, 2, 3, 'end']);

        expect(call.end).toHaveBeenCalled();
        expect(call.on).toHaveBeenCalledWith('cancelled', expect.any(Function));
        expect(call.on).toHaveBeenCalledWith('drain', expect.any(Function));
        expect(call.off).toHaveBeenCalledWith(
          'cancelled',
          expect.any(Function),
        );
        expect(call.off).toHaveBeenCalledWith('drain', expect.any(Function));

        await result;
      });
    });
  });

  describe('createUnaryServiceMethod', () => {
    it('should return observable', () => {
      const fn = server.createUnaryServiceMethod(vi.fn());
      expect(fn).toBeTypeOf('function');
    });
    describe('on call', () => {
      it('should call native & callback methods', async () => {
        const call = {
          write: vi.fn(),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        };
        const callback = vi.fn();
        const native = vi.fn();

        await server.createUnaryServiceMethod(native)(call, callback);
        expect(native).toHaveBeenCalled();
        expect(callback).toHaveBeenCalled();
      });

      it('should answer once and end the subscription for a stream that stays open', async () => {
        const call = Object.assign(new EventEmitter(), { request: {} });
        const callback = vi.fn();
        const responses = new Subject<string>();
        const endHook = vi.fn();
        (server as any).onProcessingEndHook = endHook;

        await server.createUnaryServiceMethod(() => responses)(
          call as any,
          callback,
        );
        responses.next('first');
        await Promise.resolve();
        expect(responses.observed).toBe(false);
        responses.next('second');
        await Promise.resolve();

        expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'first');
        expect(endHook).toHaveBeenCalledOnce();
      });

      it('should let a stream that ends with its first value complete', async () => {
        const call = Object.assign(new EventEmitter(), { request: {} });
        const callback = vi.fn();
        const complete = vi.fn();

        await server.createUnaryServiceMethod(() =>
          of('answer').pipe(tap({ complete })),
        )(call as any, callback);
        await Promise.resolve();

        expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'answer');
        expect(complete).toHaveBeenCalledOnce();
      });

      it('should answer with the first value when an error follows it', async () => {
        const call = Object.assign(new EventEmitter(), { request: {} });
        const callback = vi.fn();

        await server.createUnaryServiceMethod(() =>
          concat(
            of('answer'),
            throwError(() => new Error('too late')),
          ),
        )(call as any, callback);
        await Promise.resolve();

        expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'answer');
      });

      it('should end a stream at a second value that follows the first at once', async () => {
        const call = Object.assign(new EventEmitter(), { request: {} });
        const callback = vi.fn();
        const emitted = vi.fn();

        await server.createUnaryServiceMethod(() =>
          of('first', 'second', 'third').pipe(tap(emitted)),
        )(call as any, callback);
        await Promise.resolve();

        expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'first');
        expect(emitted).toHaveBeenCalledTimes(2);
      });

      it.each<[string, (responses: Subject<string>) => void]>([
        ['stays open', responses => responses.next('answer')],
        [
          'completes',
          responses => {
            responses.next('answer');
            responses.complete();
          },
        ],
        ['fails', responses => responses.error(new Error('failed'))],
      ])(
        'should not let an error of the end hook go uncaught for a stream that %s',
        async (_, respond) => {
          const call = Object.assign(new EventEmitter(), { request: {} });
          const callback = vi.fn();
          const responses = new Subject<string>();
          const endHook = vi.fn(() => {
            throw new Error('hook failed');
          });
          (server as any).onProcessingEndHook = endHook;
          const uncaught = vi.fn();
          process.on('uncaughtException', uncaught);

          try {
            await server.createUnaryServiceMethod(() => responses)(
              call as any,
              callback,
            );
            respond(responses);
            // rxjs reports an error it has no observer for in a timer
            await new Promise(resolve => setTimeout(resolve, 5));
          } finally {
            process.off('uncaughtException', uncaught);
          }

          expect(callback).toHaveBeenCalledOnce();
          expect(endHook).toHaveBeenCalledOnce();
          expect(uncaught).not.toHaveBeenCalled();
        },
      );

      it('should call the processing end hook when the handler errors', async () => {
        const call = {
          request: { data: [1, 2, 3] },
          write: vi.fn(),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        };
        const callback = vi.fn();
        const error = new Error('handler threw');
        const native = vi.fn().mockReturnValue(throwError(() => error));
        let endHookArgs: unknown[] | undefined;

        (server as any).onProcessingEndHook = (...args: unknown[]) => {
          endHookArgs = args;
        };

        await server.createUnaryServiceMethod(native)(call as any, callback);

        expect(callback).toHaveBeenCalledWith(error);
        expect(endHookArgs).not.toBeUndefined();
        expect(endHookArgs![0]).toBe(server.transportId);
        expect(endHookArgs![1]).toEqual(call.request);
      });

      it('should fail the call when the handler completes without a response', async () => {
        const call = {
          write: vi.fn(),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        };
        const callback = vi.fn();

        await server.createUnaryServiceMethod(() => EMPTY)(call, callback);

        expect(callback).toHaveBeenCalledExactlyOnceWith({
          code: GrpcStatus.INTERNAL,
          details: 'The handler completed without emitting a response',
        });
      });

      it('should await when a promise is return by the native', async () => {
        const call = {
          write: vi.fn(),
          end: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        };
        const callback = vi.fn();

        const native = vi.fn().mockReturnValue(
          (() => {
            const sub = new ReplaySubject<any>(1);
            sub.next(new Promise(resolve => resolve({ foo: 'bar' })));
            return sub.asObservable();
          })(),
        );

        await server.createUnaryServiceMethod(native)(call, callback);
        expect(native).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith(null, { foo: 'bar' });
      });
    });
  });

  describe('createRequestStreamMethod', () => {
    it('should wrap call into Subject', async () => {
      const handler = vi.fn();
      const fn = server.createRequestStreamMethod(handler, false);
      const call = {
        on: (event, callback) => callback(),
        off: vi.fn(),
        end: vi.fn(),
        write: vi.fn(),
      };
      await fn(call as any, vi.fn());

      expect(handler).toHaveBeenCalled();
    });

    it('should wrap call into Subject with metadata', async () => {
      const handler = vi.fn();
      const fn = server.createRequestStreamMethod(handler, false);
      const call = {
        on: (event, callback) => callback(),
        off: vi.fn(),
        end: vi.fn(),
        write: vi.fn(),
        metadata: {
          test: '123',
        },
      };
      await fn(call as any, vi.fn());

      expect(handler).toHaveBeenCalled();
      expect(handler.mock.calls[0][1]).toBe(call.metadata);
    });

    describe('when response is not a stream', () => {
      it('should call callback', async () => {
        const handler = async () => ({ test: true });
        const fn = server.createRequestStreamMethod(handler, false);
        const call = {
          on: (event, callback) => {
            if (event !== CANCELLED_EVENT) {
              callback();
            }
          },
          off: vi.fn(),
          end: vi.fn(),
          write: vi.fn(() => false),
        };

        const responseCallback = vi.fn();
        await fn(call as any, responseCallback);

        expect(responseCallback).toHaveBeenCalled();
      });

      it('should call callback when handler resolves to undefined', async () => {
        const handler = async () => undefined;
        const fn = server.createRequestStreamMethod(handler, false);
        const call = {
          on: (event, callback) => {
            if (event !== CANCELLED_EVENT) {
              callback();
            }
          },
          off: vi.fn(),
          end: vi.fn(),
          write: vi.fn(),
        };

        const responseCallback = vi.fn();
        await fn(call as any, responseCallback);

        expect(responseCallback).toHaveBeenCalledExactlyOnceWith(
          null,
          undefined,
        );
      });

      it('should handle error thrown in handler', async () => {
        const error = new Error('Error');
        const handler = async () => throwError(() => error);
        const fn = server.createRequestStreamMethod(handler, false);
        const call = {
          on: (event, callback) => {
            if (event !== CANCELLED_EVENT) {
              callback();
            }
          },
          off: vi.fn(),
          end: vi.fn(),
          write: vi.fn(),
        };

        const responseCallback = vi.fn();
        await fn(call as any, responseCallback);

        expect(responseCallback).toHaveBeenCalledOnce();
        expect(responseCallback.mock.calls[0]).toEqual([error, null]);
      });

      describe('when response is a stream', () => {
        /**
         * A helper to create a repeated fixture to test streaming writes against.
         */
        async function createCall() {
          const emitter = new EventTarget();

          // If we write more than this number, the call will become unwritable.
          const highwaterMark = 2;
          let writeCounter = 0;

          // What has been "written" so far.
          const written: any[] = [];

          const drain = () => {
            writeCounter = 0;
            emitter.dispatchEvent(new Event('drain'));
          };

          const cancel = () => {
            emitter.dispatchEvent(new Event(CANCELLED_EVENT));
          };

          const call = {
            write: vi.fn(value => {
              // Simulating a writable stream becoming overwhelmed.
              if (writeCounter++ < highwaterMark) {
                // We can write this value to the stream.
                written.push(value);
              }
              // But as soon as we pass the highwater mark, we can't write anymore.
              return writeCounter < highwaterMark;
            }),
            end: vi.fn(() => {
              written.push('end');
            }),
            emit: vi.fn(),
            request: vi.fn(),
            metadata: vi.fn(),
            sendMetadata: vi.fn(),
            on: (name, cb) => {
              emitter.addEventListener(name, cb);
            },
            off: (name, cb) => {
              emitter.removeEventListener(name, cb);
            },
            fire: {
              drain,
              cancel,
            },
          };

          const callback = vi.fn();

          const subject = new Subject<string>();
          const handlerResult = Promise.resolve(subject);
          const methodHandler = () => handlerResult;

          const serviceMethod = server.createRequestStreamMethod(
            methodHandler,
            true,
          );

          const result = serviceMethod(call, callback);

          await handlerResult;

          return { call, written, result, subject };
        }

        it('should call write() and end() for streams from promises', async () => {
          const handler = async () => ({ test: true });
          const fn = server.createRequestStreamMethod(handler, true);
          const call = {
            on: (event, callback) => {
              if (event !== CANCELLED_EVENT) {
                callback();
              }
            },
            off: vi.fn(),
            end: vi.fn(),
            write: vi.fn(() => true),
          };

          await fn(call as any, null!);

          expect(call.write).toHaveBeenCalled();
          expect(call.end).toHaveBeenCalled();
        });

        it('should drain all values emitted from the observable while waiting for the drain event from the call', async () => {
          const { call, written, result, subject } = await createCall();

          subject.next('a');
          subject.next('b');
          expect(written).toEqual(['a', 'b']);
          subject.next('c'); // can't be written yet.
          expect(written).toEqual(['a', 'b']);
          call.fire.drain();
          subject.next('d');
          expect(written).toEqual(['a', 'b', 'c', 'd']);
          subject.next('e'); // can't be written yet.
          expect(written).toEqual(['a', 'b', 'c', 'd']);
          call.fire.drain();
          expect(written).toEqual(['a', 'b', 'c', 'd', 'e']);
          subject.next('f');
          expect(written).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
          subject.complete();
          expect(written).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'end']);

          return result;
        });

        it(
          'should drain all values emitted from the observable while waiting for the drain event from the call ' +
            'even if the call becomes unwritable during draining',
          async () => {
            const { call, written, result, subject } = await createCall();

            subject.next('a');
            subject.next('b');
            subject.next('c');
            subject.next('d');
            subject.next('e');
            expect(written).toEqual(['a', 'b']);
            call.fire.drain();
            expect(written).toEqual(['a', 'b', 'c', 'd']);
            call.fire.drain();
            expect(written).toEqual(['a', 'b', 'c', 'd', 'e']);
            subject.complete();
            expect(written).toEqual(['a', 'b', 'c', 'd', 'e', 'end']);

            return result;
          },
        );

        it('should wait to end until after the internal buffer has drained', async () => {
          const { call, written, result, subject } = await createCall();

          subject.next('a');
          subject.next('b');
          subject.next('c');
          subject.next('d');
          subject.next('e');
          subject.complete();
          expect(written).toEqual(['a', 'b']);
          call.fire.drain();
          expect(written).toEqual(['a', 'b', 'c', 'd']);
          call.fire.drain();
          expect(written).toEqual(['a', 'b', 'c', 'd', 'e', 'end']);

          return result;
        });

        it('should end the subscription to the source if the call is cancelled', async () => {
          const { call, subject, result } = await createCall();

          expect(subject.observed).toBe(true);
          call.fire.cancel();
          expect(subject.observed).toBe(false);
          expect(call.end).toHaveBeenCalled();

          return result;
        });

        it('should wait to throw errors from the observable source until after the internal buffer has drained', async () => {
          const { call, written, result, subject } = await createCall();
          const error = new Error('test');
          subject.next('a');
          subject.next('b');
          subject.next('c');
          subject.next('d');
          subject.next('e');
          subject.error(error);
          expect(written).toEqual(['a', 'b']);
          call.fire.drain();
          expect(written).toEqual(['a', 'b', 'c', 'd']);
          call.fire.drain();
          expect(written).toEqual(['a', 'b', 'c', 'd', 'e', 'end']);

          try {
            await result;
          } catch (err) {
            expect(err).toBe(error);
          }
        });
      });
    });
  });

  describe('when the client of a bidirectional call does not read the responses', () => {
    // Like a grpc-js call: a response is written once the client reads it,
    // and the requests are read for as long as the call is flowing
    function createCall() {
      const pendingWrites: Array<() => void> = [];
      const call = Object.assign(
        new Duplex({
          objectMode: true,
          readableHighWaterMark: 1,
          writableHighWaterMark: 1,
          read() {},
          write(_chunk, _encoding, callback) {
            pendingWrites.push(callback);
          },
        }),
        { request: {}, metadata: {}, cancelled: false },
      );
      const readResponses = () =>
        pendingWrites.splice(0).forEach(write => write());
      return { call, readResponses };
    }

    const tick = () => new Promise(resolve => setImmediate(resolve));

    it('should stop reading requests until the client reads the responses', async () => {
      const { call, readResponses } = createCall();
      const handled: number[] = [];
      const echo = (requests: any) => {
        requests.drainBuffer?.();
        return requests.pipe(tap((request: number) => handled.push(request)));
      };

      const result = server.createRequestStreamMethod(echo, true)(
        call as any,
        vi.fn(),
      );
      await tick();
      for (let request = 0; request < 5; request++) {
        call.push(request);
      }
      await tick();

      expect(handled).toEqual([0]);
      expect(call.isPaused()).toBe(true);

      readResponses();
      await tick();
      expect(handled).toEqual([0, 1]);

      while (handled.length < 5) {
        readResponses();
        await tick();
      }
      call.push(null);
      await tick();
      readResponses();
      await result;

      expect(handled).toEqual([0, 1, 2, 3, 4]);
    });
  });

  describe('when the client of a streaming call does not read the responses', () => {
    const tooManyPendingResponsesError = {
      code: GrpcStatus.RESOURCE_EXHAUSTED,
      details: 'Too many responses are waiting for the client to read them',
    };

    // How long more responses than allowed may wait, in milliseconds
    const timeout = 30_000;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const tick = () => new Promise(resolve => setImmediate(resolve));

    // Like a grpc-js call: a response is written once the client reads it.
    // Two responses fit in the call, the others wait for a "drain".
    function createCall() {
      const pendingWrites: Array<() => void> = [];
      const written: unknown[] = [];
      const errors: unknown[] = [];
      const call = Object.assign(
        new Writable({
          objectMode: true,
          highWaterMark: 2,
          write(chunk, _encoding, callback) {
            pendingWrites.push(() => {
              written.push(chunk);
              callback();
            });
          },
        }),
        { request: {}, metadata: {}, cancelled: false },
      );
      call.on('error', err => errors.push(err));
      const readOnce = async () => {
        pendingWrites.splice(0).forEach(write => write());
        await tick();
      };
      const readResponses = async () => {
        while (pendingWrites.length > 0) {
          await readOnce();
        }
      };
      return { call, written, errors, readOnce, readResponses };
    }

    function createServer(maxPendingResponses?: number) {
      const grpcServer = new ServerGrpc({
        protoPath: join(import.meta.dirname, './test.proto'),
        package: 'test',
        ...(isUndefined(maxPendingResponses) ? {} : { maxPendingResponses }),
      });
      const warn = vi.fn();
      (grpcServer as any).logger = Object.assign(new NoopLogger(), { warn });
      return { grpcServer, warn };
    }

    // A live stream, which emits whether or not the client reads. The call
    // takes the first two responses, the others wait.
    async function watch(grpcServer: ServerGrpc, waiting: number) {
      const feed = new Subject<number>();
      const testCall = createCall();
      const result = grpcServer.createStreamServiceMethod(() => feed)(
        testCall.call,
        vi.fn(),
      );
      await tick();
      feed.next(0);
      feed.next(1);
      await tick();
      for (let n = 0; n < waiting; n++) {
        feed.next(n + 2);
        await tick();
      }
      return { ...testCall, feed, result };
    }

    it('should limit the waiting responses to 1000 by default', () => {
      expect(createServer().grpcServer['maxPendingResponses']).toBe(1000);
    });

    it('should limit the waiting responses to 1000 when given a value that is not a number', () => {
      // Such as Number(process.env.UNSET)
      expect(createServer(NaN).grpcServer['maxPendingResponses']).toBe(1000);
    });

    it('should keep the call while no more responses wait than allowed', async () => {
      const { grpcServer, warn } = createServer(3);
      const { feed, errors, written, readResponses, result } = await watch(
        grpcServer,
        3,
      );
      vi.advanceTimersByTime(timeout);

      expect(errors).toEqual([]);
      expect(feed.observed).toBe(true);
      expect(warn).not.toHaveBeenCalled();

      feed.complete();
      await readResponses();
      await result;
      expect(written).toEqual([0, 1, 2, 3, 4]);
      expect(errors).toEqual([]);
    });

    it('should fail the call once more responses than allowed have waited for too long', async () => {
      const { grpcServer, warn } = createServer(3);
      const { feed, errors, written, readResponses, result } = await watch(
        grpcServer,
        4,
      );
      vi.advanceTimersByTime(timeout - 1);

      expect(errors).toEqual([]);
      expect(feed.observed).toBe(true);
      expect(warn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      await tick();

      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      expect(warn).toHaveBeenCalledOnce();
      await result;

      // Only what the call took before is written
      await readResponses();
      expect(written).toEqual([0, 1]);
    });

    it('should fail the call at once when far more responses wait than allowed', async () => {
      const { grpcServer, warn } = createServer(3);
      const { feed, errors } = await watch(grpcServer, 300);

      expect(errors).toEqual([]);
      expect(feed.observed).toBe(true);

      feed.next(300);
      await tick();

      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      expect(warn).toHaveBeenCalledOnce();
    });

    it('should fail the call of a client that reads but does not catch up', async () => {
      const { grpcServer } = createServer(3);
      const { feed, errors, written, readOnce, result } = await watch(
        grpcServer,
        4,
      );
      for (let elapsed = 0; elapsed < timeout; elapsed += 1000) {
        for (let n = 0; n < 4; n++) {
          feed.next(n);
        }
        await readOnce();
        vi.advanceTimersByTime(1000);
      }
      await tick();

      expect(written.length).toBeGreaterThan(2);
      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      await result;
    });

    it('should keep the call while its client catches up in time', async () => {
      const { grpcServer, warn } = createServer(3);
      const { feed, errors, written, readResponses, result } = await watch(
        grpcServer,
        20,
      );
      for (let n = 0; n < 3; n++) {
        vi.advanceTimersByTime(timeout - 1);
        await readResponses();
        for (let i = 0; i < 20; i++) {
          feed.next(i);
          await tick();
        }
      }

      expect(errors).toEqual([]);
      expect(feed.observed).toBe(true);

      feed.complete();
      await readResponses();
      await result;
      expect(written).toHaveLength(82);
      expect(warn).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      ['completes', (feed: Subject<number>) => feed.complete(), []],
      [
        'fails',
        (feed: Subject<number>) => feed.error({ code: GrpcStatus.ABORTED }),
        [{ code: GrpcStatus.ABORTED }],
      ],
    ])(
      'should send what waits when the handler %s',
      async (_, settle, expectedErrors) => {
        const { grpcServer } = createServer(3);
        const { feed, errors, written, readResponses, result } = await watch(
          grpcServer,
          20,
        );
        settle(feed);
        vi.advanceTimersByTime(timeout);
        await readResponses();
        await result;

        expect(written).toHaveLength(22);
        expect(errors).toEqual(expectedErrors);
      },
    );

    it('should count the responses that wait behind a pending promise', async () => {
      const { grpcServer } = createServer(3);
      const feed = new Subject<unknown>();
      const { call, errors } = createCall();
      const result = grpcServer.createStreamServiceMethod(() => feed)(
        call,
        vi.fn(),
      );
      await tick();
      feed.next(new Promise(() => {}));
      await tick();
      for (let n = 0; n < 4; n++) {
        feed.next(n);
        await tick();
      }
      vi.advanceTimersByTime(timeout);
      await tick();

      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      await result;
    });

    it('should not fail the call when the limit is disabled', async () => {
      const { grpcServer } = createServer(0);
      const { feed, errors, written, readResponses, result } = await watch(
        grpcServer,
        20,
      );
      vi.advanceTimersByTime(timeout);

      expect(errors).toEqual([]);
      expect(feed.observed).toBe(true);

      feed.complete();
      await readResponses();
      await result;
      expect(written).toHaveLength(22);
    });

    it.each([
      [
        'emitted while the handler is subscribed to',
        (rows: number[]) => from(rows),
      ],
      [
        'emitted once a promise resolves, as through an interceptor',
        (rows: number[]) => from(Promise.resolve(rows)).pipe(mergeAll()),
      ],
      [
        'that are promises',
        (rows: number[]) => from(rows).pipe(map(async row => row)),
      ],
    ])(
      'should send a result of more responses than allowed %s',
      async (_, toResponses) => {
        const { grpcServer, warn } = createServer(3);
        const rows = Array.from({ length: 10 }, (__, n) => n);
        const { call, errors, written, readResponses } = createCall();

        let isSettled = false;
        const result = grpcServer
          .createStreamServiceMethod(() => toResponses(rows))(call, vi.fn())
          .then(() => (isSettled = true));
        await tick();
        vi.advanceTimersByTime(timeout);
        while (!isSettled) {
          await tick();
          await readResponses();
        }
        await result;

        expect(errors).toEqual([]);
        expect(written).toEqual(rows);
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it('should send a batch of more responses than allowed once the client has caught up', async () => {
      const { grpcServer } = createServer(3);
      const feed = new Subject<number>();
      const { call, errors, written, readResponses } = createCall();
      const result = grpcServer.createStreamServiceMethod(() => feed)(
        call,
        vi.fn(),
      );
      await tick();

      for (let batch = 0; batch < 2; batch++) {
        for (let n = 0; n < 10; n++) {
          feed.next(batch * 10 + n);
        }
        vi.advanceTimersByTime(timeout);
        await readResponses();
      }
      feed.complete();
      await result;

      expect(errors).toEqual([]);
      expect(written).toHaveLength(20);
    });

    it('should count a batch emitted while responses wait', async () => {
      const { grpcServer } = createServer(3);
      const { feed, errors, result } = await watch(grpcServer, 1);
      for (let n = 0; n < 3; n++) {
        feed.next(n + 3);
      }
      vi.advanceTimersByTime(timeout);
      await tick();

      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      await result;
    });

    it('should fail a bidirectional call whose responses do not depend on the requests', async () => {
      const { grpcServer } = createServer(3);
      const feed = new Subject<number>();
      const call = Object.assign(
        new Duplex({
          objectMode: true,
          highWaterMark: 2,
          read() {},
          write(_chunk, _encoding, _callback) {},
        }),
        { request: {}, metadata: {}, cancelled: false },
      );
      const errors: unknown[] = [];
      call.on('error', err => errors.push(err));

      const result = grpcServer.createRequestStreamMethod(() => feed, true)(
        call as any,
        vi.fn(),
      );
      await tick();
      feed.next(0);
      feed.next(1);
      await tick();
      for (let n = 0; n < 4; n++) {
        feed.next(n + 2);
        await tick();
      }
      vi.advanceTimersByTime(timeout);
      await tick();

      expect(errors).toEqual([tooManyPendingResponsesError]);
      expect(feed.observed).toBe(false);
      await result;
    });
  });

  describe('bufferUntilDrained', () => {
    const tick = () => new Promise(resolve => setImmediate(resolve));

    it('should preserve message order while replay is pending', async () => {
      const buffer = untypedServer.bufferUntilDrained();
      buffer.next('first');
      const stream = buffer.subject.asObservable();
      stream.drainBuffer();
      const result = lastValueFrom(stream.pipe(toArray()));

      buffer.next('second');
      await tick();
      buffer.next('third');
      buffer.complete();

      expect(await result).toEqual(['first', 'second', 'third']);
    });

    it('should retain messages received before subscribing to the pending replay', async () => {
      const buffer = untypedServer.bufferUntilDrained();
      buffer.next('first');
      const stream = buffer.subject.asObservable();
      stream.drainBuffer();
      buffer.next('second');
      buffer.complete();

      expect(await lastValueFrom(stream.pipe(toArray()))).toEqual([
        'first',
        'second',
      ]);
    });

    it('should deliver messages to consumers before replay is requested', async () => {
      const buffer = untypedServer.bufferUntilDrained();
      const stream = buffer.subject.asObservable();
      const result = firstValueFrom(stream);

      buffer.next('first');

      expect(await result).toBe('first');
      stream.drainBuffer();
      buffer.complete();
      await tick();
    });
  });

  describe('createRequestStreamMethod with an async @GrpcStreamMethod handler', () => {
    const tick = () => new Promise(resolve => setImmediate(resolve));

    function createCall() {
      return Object.assign(new EventEmitter(), {
        request: {},
        metadata: {},
        cancelled: false,
        write: vi.fn(() => true),
        end: vi.fn(),
      });
    }

    async function sendRequests(
      handler: (stream: Observable<number>) => Promise<unknown>,
      afterData: () => void = () => {},
    ) {
      const call = createCall();
      const callback = vi.fn();
      void server.createRequestStreamMethod(handler, false)(
        call as never,
        callback,
      );
      await tick();
      call.emit('data', 1);
      call.emit('data', 2);
      afterData();
      call.emit('end');
      await new Promise(resolve => setTimeout(resolve, 20));
      return callback;
    }

    it('should answer a handler that awaits the whole request stream', async () => {
      class Controller {
        @GrpcStreamMethod('Svc', 'Sum')
        async sum(messages: Observable<number>) {
          const all = await lastValueFrom(messages.pipe(toArray()));
          return { total: all.reduce((a, b) => a + b, 0) };
        }
      }
      const controller = new Controller();

      const callback = await sendRequests(messages => controller.sum(messages));

      expect(callback).toHaveBeenCalledWith(null, { total: 3 });
    });

    it('should deliver each message once to a handler that subscribes before awaiting', async () => {
      const seen: number[] = [];
      let release!: () => void;
      class Controller {
        @GrpcStreamMethod('Svc', 'Collect')
        async collect(messages: Observable<number>) {
          messages.subscribe(value => seen.push(value));
          await new Promise<void>(resolve => (release = resolve));
          return {};
        }
      }
      const controller = new Controller();

      await sendRequests(
        messages => controller.collect(messages),
        () => release(),
      );

      expect(seen).toEqual([1, 2]);
    });
  });

  describe('createRequestStreamMethod processing end hook', () => {
    function createCall() {
      return Object.assign(new EventEmitter(), {
        request: { data: [] },
        metadata: {},
        cancelled: false,
        write: vi.fn(() => true),
        end: vi.fn(),
      });
    }

    // What grpc-js emits on the server call: a client cancellation arrives as
    // "end", "cancelled" and "close"; an expired deadline as "cancelled" and
    // "close". Neither produces an "error" event.
    function cancelCall(
      call: ReturnType<typeof createCall>,
      { halfClosed = true } = {},
    ) {
      if (halfClosed) {
        call.emit('end');
      }
      call.cancelled = true;
      call.emit('cancelled', 'cancelled');
      call.emit('close');
    }

    function bindEndHook() {
      const endHook = vi.fn();
      untypedServer.onProcessingEndHook = endHook;
      return endHook;
    }

    const tick = () => new Promise(resolve => setImmediate(resolve));

    // The shape `@GrpcStreamMethod` produces: the handler consumes the request
    // stream and the buffer is drained once it runs.
    const consumingHandler = (stream: any) => {
      stream.drainBuffer?.();
      return lastValueFrom(stream.pipe(toArray()));
    };

    // The same handler behind an async guard or interceptor: it only drains
    // the buffer once the client may already be done.
    const delayedConsumingHandler = async (stream: any) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return consumingHandler(stream);
    };

    it('should run the end hook once the handler finishes, after the call has ended', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();

      const result = server.createRequestStreamMethod(consumingHandler, false)(
        call as any,
        callback,
      );
      await tick();
      call.emit('data', 'x');
      call.emit('end');
      await result;

      expect(callback).toHaveBeenCalledWith(null, ['x']);
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should deliver the buffered messages when the call ends before the handler drains', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();

      const result = server.createRequestStreamMethod(
        delayedConsumingHandler,
        false,
      )(call as any, callback);
      call.emit('data', 'a');
      call.emit('data', 'b');
      call.emit('end');
      await result;

      expect(callback).toHaveBeenCalledWith(null, ['a', 'b']);
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should settle a consuming handler and run the end hook when the client cancels', async () => {
      const endHook = bindEndHook();
      const call = createCall();

      const result = server.createRequestStreamMethod(consumingHandler, false)(
        call as any,
        vi.fn(),
      );
      await tick();
      call.emit('data', 'x');
      cancelCall(call);
      await result;

      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should settle a consuming handler and run the end hook when the deadline expires', async () => {
      const endHook = bindEndHook();
      const call = createCall();

      const result = server.createRequestStreamMethod(consumingHandler, false)(
        call as any,
        vi.fn(),
      );
      await tick();
      call.emit('data', 'x');
      cancelCall(call, { halfClosed: false });
      await result;

      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should settle a consuming handler when the deadline expires before it drains', async () => {
      const endHook = bindEndHook();
      const call = createCall();

      const result = server.createRequestStreamMethod(
        delayedConsumingHandler,
        false,
      )(call as any, vi.fn());
      call.emit('data', 'x');
      cancelCall(call, { halfClosed: false });
      await result;

      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should fail the call when the handler completes without a response', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();

      const result = server.createRequestStreamMethod((stream: any) => {
        stream.drainBuffer?.();
        return stream.pipe(ignoreElements());
      }, false)(call as any, callback);
      await tick();
      call.emit('data', 'x');
      call.emit('end');
      await result;

      expect(callback).toHaveBeenCalledExactlyOnceWith(
        {
          code: GrpcStatus.INTERNAL,
          details: 'The handler completed without emitting a response',
        },
        null,
      );
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should not error the request stream when the handler errors the response stream', async () => {
      const call = createCall();
      const responseError = new Error('response failed');
      const requestErrors: unknown[] = [];
      const serverErrors: unknown[] = [];
      call.on('error', e => serverErrors.push(e));

      const handler = (stream: any) => {
        stream.subscribe({ error: (e: unknown) => requestErrors.push(e) });
        stream.drainBuffer?.();
        return throwError(() => responseError);
      };

      await server.createRequestStreamMethod(handler, true)(
        call as any,
        vi.fn(),
      );

      // The error still reaches the call, which sends it to the client
      expect(serverErrors).toEqual([responseError]);
      expect(requestErrors).toEqual([]);
    });

    it('should not error the request stream when the response errors after draining', async () => {
      const call = createCall();
      // Backpressure: the first write asks the server to wait for "drain"
      call.write.mockReturnValueOnce(false);
      const responseError = new Error('response failed');
      const requestErrors: unknown[] = [];
      const serverErrors: unknown[] = [];
      call.on('error', e => serverErrors.push(e));

      const handler = (stream: any) => {
        stream.subscribe({ error: (e: unknown) => requestErrors.push(e) });
        stream.drainBuffer?.();
        return concat(
          of('a', 'b'),
          throwError(() => responseError),
        );
      };

      const result = server.createRequestStreamMethod(handler, true)(
        call as any,
        vi.fn(),
      );
      await tick();
      // The error waits for the buffered value to be written
      expect(serverErrors).toEqual([]);
      call.emit('drain');
      await result;

      expect(call.write.mock.calls).toEqual([['a'], ['b']]);
      expect(serverErrors).toEqual([responseError]);
      expect(requestErrors).toEqual([]);
    });

    it('should still pass a transport error on to the request stream', async () => {
      const call = createCall();
      const transportError = new Error('transport failed');
      const requestErrors: unknown[] = [];

      const handler = (stream: any) => {
        stream.subscribe({ error: (e: unknown) => requestErrors.push(e) });
        stream.drainBuffer?.();
        return NEVER;
      };

      const result = server.createRequestStreamMethod(handler, true)(
        call as any,
        vi.fn(),
      );
      await tick();
      call.emit('error', transportError);

      expect(requestErrors).toEqual([transportError]);
      call.emit('cancelled', 'cancelled');
      await result;
    });

    it('should run the end hook when the call errors', async () => {
      const endHook = bindEndHook();
      const call = createCall();

      const result = server.createRequestStreamMethod(
        async () => ({ test: true }),
        false,
      )(call as any, vi.fn());
      call.emit('error', new Error('boom'));
      await result;

      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should run the end hook once and fail the call when the call errors under a consuming handler', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();
      untypedServer.logger = new NoopLogger();

      const result = server.createRequestStreamMethod(consumingHandler, false)(
        call as any,
        callback,
      );
      await tick();
      call.emit('error', new Error('boom'));

      await expect(result).resolves.toBeUndefined();
      expect(callback).toHaveBeenCalledExactlyOnceWith(internalError, null);
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should run the end hook when the client cancels a stream response call', async () => {
      const endHook = bindEndHook();
      const subject = new Subject<string>();
      const call = createCall();

      const result = server.createRequestStreamMethod(
        () => Promise.resolve(subject),
        true,
      )(call as any, vi.fn());
      await tick();
      cancelCall(call);
      await result;

      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should run the end hook when a stream response starts after the client cancelled', async () => {
      const endHook = bindEndHook();
      const call = createCall();

      const result = server.createRequestStreamMethod(async (stream: any) => {
        await consumingHandler(stream);
        await new Promise(resolve => setTimeout(resolve, 10));
        return of('a', 'b', 'c');
      }, true)(call as any, vi.fn());
      await tick();
      cancelCall(call);
      await result;

      expect(call.write).not.toHaveBeenCalled();
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should let an error thrown by the end hook surface', async () => {
      untypedServer.onProcessingEndHook = () => {
        throw new Error('hook failed');
      };
      const call = createCall();

      const result = server.createRequestStreamMethod(
        async () => ({ test: true }),
        false,
      )(call as any, vi.fn());
      call.emit('end');

      await expect(result).rejects.toThrow('hook failed');
    });
  });

  describe('processing hooks', () => {
    const error = new Error('handler rejected');

    function bindHooks() {
      const endHook = vi.fn();
      untypedServer.onProcessingStartHook = (
        _transportId: unknown,
        _ctx: unknown,
        fn: () => Promise<void>,
      ) => fn();
      untypedServer.onProcessingEndHook = endHook;
      return endHook;
    }

    const createCall = () => ({
      request: { data: [1, 2, 3] },
      metadata: {},
      write: vi.fn(() => true),
      end: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    });

    const spyOnLoggerError = () =>
      vi.spyOn(untypedServer.logger, 'error').mockImplementation(() => {});

    describe('createUnaryServiceMethod', () => {
      it('should run the end hook once, with the request, when the handler completes', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const callback = vi.fn();

        await server.createUnaryServiceMethod(async () => 'response')(
          call as any,
          callback,
        );

        expect(callback).toHaveBeenCalledWith(null, 'response');
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      // A rejection that bypassed the exception filters (a filter that
      // throws) would otherwise go unhandled: grpc-js drops the promise
      it('should run the end hook once and fail the call when the handler rejects', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const callback = vi.fn();
        const loggerErrorSpy = spyOnLoggerError();

        await expect(
          server.createUnaryServiceMethod(async () => {
            throw error;
          })(call as any, callback),
        ).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledExactlyOnceWith(internalError);
        expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(error);
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should fail the call when a response promise rejects', async () => {
        bindHooks();
        const callback = vi.fn();
        const loggerErrorSpy = spyOnLoggerError();

        await server.createUnaryServiceMethod(() =>
          of('hero').pipe(
            map(async () => {
              throw error;
            }),
          ),
        )(createCall() as any, callback);
        await new Promise(resolve => setImmediate(resolve));

        expect(callback).toHaveBeenCalledExactlyOnceWith(internalError);
        expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(error);
      });
    });

    describe('createStreamServiceMethod', () => {
      it('should run the end hook once and fail the call when the handler rejects', async () => {
        const endHook = bindHooks();
        const call = createCall();
        spyOnLoggerError();

        await expect(
          server.createStreamServiceMethod(async () => {
            throw error;
          })(call as any, vi.fn()),
        ).resolves.toBeUndefined();

        expect(call.emit).toHaveBeenCalledExactlyOnceWith(
          'error',
          internalError,
        );
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });
    });

    describe('createRequestStreamMethod', () => {
      it('should run the end hook once and fail the call when the call ends and the handler then rejects', async () => {
        const endHook = bindHooks();
        const callback = vi.fn();
        const call = {
          ...createCall(),
          // Fires every listener as soon as it is registered, so the call has
          // already ended by the time the handler rejects.
          on: (event: string, listener: () => void) => {
            if (event !== CANCELLED_EVENT) {
              listener();
            }
          },
        };
        spyOnLoggerError();

        await expect(
          server.createRequestStreamMethod(async () => {
            throw error;
          }, false)(call as any, callback),
        ).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledExactlyOnceWith(internalError, null);
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should fail the call when the response promise rejects', async () => {
        bindHooks();
        const callback = vi.fn();
        const loggerErrorSpy = spyOnLoggerError();

        await expect(
          server.createRequestStreamMethod(
            () =>
              of('hero').pipe(
                map(async () => {
                  throw error;
                }),
              ),
            false,
          )(createCall() as any, callback),
        ).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledExactlyOnceWith(internalError, null);
        expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(error);
      });

      it('should fail a stream response call when the handler rejects', async () => {
        bindHooks();
        const call = createCall();
        spyOnLoggerError();

        await expect(
          server.createRequestStreamMethod(async () => {
            throw error;
          }, true)(call as any, vi.fn()),
        ).resolves.toBeUndefined();

        expect(call.emit).toHaveBeenCalledExactlyOnceWith(
          'error',
          internalError,
        );
      });
    });

    describe('createStreamCallMethod', () => {
      it.each([true, false])(
        'should end the subscription and run the end hook when the call is cancelled (response stream: %s)',
        async isResponseStream => {
          const endHook = bindHooks();
          const call = Object.assign(new EventEmitter(), {
            request: {},
            cancelled: false,
          });
          const shared = new Subject<unknown>();

          const done = server.createStreamCallMethod(
            async () => shared,
            isResponseStream,
          )(call as any, vi.fn());
          await new Promise(resolve => setImmediate(resolve));
          expect(shared.observed).toBe(true);

          call.emit('cancelled');
          await done;

          expect(shared.observed).toBe(false);
          expect(endHook).toHaveBeenCalledOnce();
        },
      );

      it('should not subscribe for a call cancelled while the handler ran', async () => {
        const endHook = bindHooks();
        const call = Object.assign(new EventEmitter(), {
          request: {},
          cancelled: true,
        });
        const shared = new Subject<unknown>();

        await server.createStreamCallMethod(async () => shared, true)(
          call as any,
          vi.fn(),
        );

        expect(shared.observed).toBe(false);
        expect(endHook).toHaveBeenCalledOnce();
      });

      it('should run the end hook and resolve when the handler stream completes empty', async () => {
        const endHook = bindHooks();
        const call = createCall();

        await expect(
          server.createStreamCallMethod(async () => EMPTY, true)(
            call as any,
            vi.fn(),
          ),
        ).resolves.toBeUndefined();

        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should run the end hook once and fail the call with a logged internal error when the handler rejects', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const loggerErrorSpy = spyOnLoggerError();

        await expect(
          server.createStreamCallMethod(async () => {
            throw error;
          }, true)(call as any, vi.fn()),
        ).resolves.toBeUndefined();

        expect(call.emit).toHaveBeenCalledExactlyOnceWith(
          'error',
          internalError,
        );
        expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(error);
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should pass a logged internal error to the callback when a request stream handler rejects', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const callback = vi.fn();
        const loggerErrorSpy = spyOnLoggerError();

        await expect(
          server.createStreamCallMethod(async () => {
            throw error;
          }, false)(call as any, callback),
        ).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledExactlyOnceWith(internalError, null);
        expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(error);
        expect(call.emit).not.toHaveBeenCalled();
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should emit the error of the handler stream on the call as it is', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const loggerErrorSpy = spyOnLoggerError();

        await expect(
          server.createStreamCallMethod(
            async () => throwError(() => error),
            true,
          )(call as any, vi.fn()),
        ).resolves.toBeUndefined();

        expect(call.emit).toHaveBeenCalledExactlyOnceWith('error', error);
        expect(loggerErrorSpy).not.toHaveBeenCalled();
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });

      it('should pass the error to the callback when a request stream handler errors', async () => {
        const endHook = bindHooks();
        const call = createCall();
        const callback = vi.fn();

        await expect(
          server.createStreamCallMethod(
            async () => throwError(() => error),
            false,
          )(call as any, callback),
        ).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledExactlyOnceWith(error, null);
        expect(call.emit).not.toHaveBeenCalled();
        expect(endHook).toHaveBeenCalledExactlyOnceWith(
          server.transportId,
          call.request,
        );
      });
    });
  });

  describe('processing hook context', () => {
    const createCall = (metadata: unknown) =>
      Object.assign(new EventEmitter(), {
        request: { id: 1 },
        metadata,
        write: vi.fn(() => true),
        end: vi.fn(),
        sendMetadata: vi.fn(),
      });

    const captureContext = () => {
      const contexts: any[] = [];
      server.setOnProcessingStartHook((_transportId, ctx, done) => {
        contexts.push(ctx);
        return done();
      });
      return contexts;
    };

    async function findOne() {
      return { ok: true };
    }

    it('should hold the call, named by its handler, with its metadata as packet metadata', async () => {
      const contexts = captureContext();
      const metadata = new Metadata();
      metadata.set('x-request-id', 'trace-1');
      metadata.add('x-tag', 'a');
      metadata.add('x-tag', 'b');
      metadata.set('trace-bin', Buffer.from([0x00, 0x01]));
      const call = createCall(metadata);

      await server.createUnaryServiceMethod(findOne)(call as any, vi.fn());

      const [ctx] = contexts;
      expect(ctx.operationId).toBe('findOne');
      expect(ctx.request).toBe(call.request);
      expect(ctx.metadata).toBe(metadata);
      expect(ctx.getMetadata()).toEqual({ 'x-request-id': 'trace-1' });
    });

    it.each([
      [
        'a response stream',
        (handler: Function) => server.createStreamServiceMethod(handler),
      ],
      [
        'a request stream',
        (handler: Function) => server.createRequestStreamMethod(handler, false),
      ],
      [
        'a call stream',
        (handler: Function) => server.createStreamCallMethod(handler, false),
      ],
    ])('should offer getMetadata() for %s too', async (_kind, create) => {
      const contexts = captureContext();
      const metadata = new Metadata();
      metadata.set('x-request-id', 'trace-1');
      const call = createCall(metadata);

      const result = create(findOne)(call as any, vi.fn());
      call.emit('end');
      await result;

      expect(contexts[0].getMetadata()).toEqual({ 'x-request-id': 'trace-1' });
    });

    it('should return undefined when the call has no metadata', async () => {
      const contexts = captureContext();

      await server.createUnaryServiceMethod(findOne)(
        createCall(new Metadata()) as any,
        vi.fn(),
      );
      await server.createUnaryServiceMethod(findOne)(
        createCall(undefined) as any,
        vi.fn(),
      );

      expect(contexts.map(ctx => ctx.getMetadata())).toEqual([
        undefined,
        undefined,
      ]);
    });
  });

  describe('when a unary call is cancelled', () => {
    // grpc-js emits "cancelled" when the client cancels, when the deadline
    // expires, when the connection drops and once the call has been answered
    function createCall({ cancelled = false } = {}) {
      return Object.assign(new EventEmitter(), {
        request: { id: 1 },
        metadata: {},
        cancelled,
      });
    }

    function cancelCall(call: ReturnType<typeof createCall>) {
      call.cancelled = true;
      call.emit(CANCELLED_EVENT, 'cancelled');
    }

    function bindEndHook() {
      const endHook = vi.fn();
      untypedServer.onProcessingEndHook = endHook;
      return endHook;
    }

    it('should unsubscribe from a response stream that has not emitted', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();
      const response$ = new Subject<string>();

      await server.createUnaryServiceMethod(() => response$)(call, callback);
      expect(response$.observed).toBe(true);
      cancelCall(call);

      expect(response$.observed).toBe(false);
      expect(callback).not.toHaveBeenCalled();
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });

    it('should unsubscribe from a response stream that stays open once the call is answered', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();
      const response$ = new BehaviorSubject('hero');

      await server.createUnaryServiceMethod(() => response$)(call, callback);
      await new Promise(resolve => setImmediate(resolve));
      expect(callback).toHaveBeenCalledExactlyOnceWith(null, 'hero');
      cancelCall(call);

      expect(response$.observed).toBe(false);
      expect(endHook).toHaveBeenCalledOnce();
    });

    it('should not subscribe to the response stream if the call was cancelled while the handler ran', async () => {
      const endHook = bindEndHook();
      const call = createCall({ cancelled: true });
      const callback = vi.fn();
      const response$ = new Subject<string>();

      await server.createUnaryServiceMethod(() => response$)(call, callback);

      expect(response$.observed).toBe(false);
      expect(callback).not.toHaveBeenCalled();
      expect(endHook).toHaveBeenCalledExactlyOnceWith(
        server.transportId,
        call.request,
      );
    });
  });

  describe('when a client stream call is cancelled', () => {
    function createCall() {
      return Object.assign(new EventEmitter(), {
        request: undefined,
        metadata: {},
        cancelled: false,
        end: vi.fn(),
      });
    }

    function cancelCall(call: ReturnType<typeof createCall>) {
      call.cancelled = true;
      call.emit(CANCELLED_EVENT, 'cancelled');
    }

    function bindEndHook() {
      const endHook = vi.fn();
      untypedServer.onProcessingEndHook = endHook;
      return endHook;
    }

    it('should unsubscribe from a response that has not emitted', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();
      const response$ = new Subject<string>();

      const result = server.createRequestStreamMethod(() => response$, false)(
        call as any,
        callback,
      );
      await new Promise(resolve => setImmediate(resolve));
      expect(response$.observed).toBe(true);
      cancelCall(call);
      await result;

      expect(response$.observed).toBe(false);
      expect(callback).not.toHaveBeenCalled();
      expect(endHook).toHaveBeenCalledOnce();
    });

    it('should not subscribe to the response if the call was cancelled while the handler ran', async () => {
      const endHook = bindEndHook();
      const call = createCall();
      const callback = vi.fn();
      const response$ = new Subject<string>();
      // An async guard, interceptor or pipe, or an async handler
      const handler = async () => {
        cancelCall(call);
        return response$;
      };

      const result = server.createRequestStreamMethod(handler, false)(
        call as any,
        callback,
      );
      await new Promise(resolve => setImmediate(resolve));

      expect(response$.observed).toBe(false);
      expect(callback).not.toHaveBeenCalled();
      expect(endHook).toHaveBeenCalledOnce();
      await result;
    });
  });

  describe('when an error cannot be sent as it is', () => {
    // grpc-js throws on an error that is not an object ("'message' in
    // error") and on a status message with a lone surrogate ("encodeURI")
    const stringError = 'Forbidden resource';
    const sendableStringError = {
      code: GrpcStatus.UNKNOWN,
      message: 'Forbidden resource',
    };
    const loneSurrogateError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: `Unexpected token '\ud83d', "😀" is not valid JSON`,
    };
    const sendableLoneSurrogateError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: `Unexpected token '\ufffd', "😀" is not valid JSON`,
    };
    // grpc-js converts a message that is not a string to one ("encodeURI")
    const loneSurrogateListError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: ['document 0: ok', `document 1: Unexpected token '\ud83d'`],
    };
    const sendableLoneSurrogateListError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: `document 0: ok,document 1: Unexpected token '�'`,
    };
    const loneSurrogateCauseError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: new SyntaxError(`Unexpected token '\ud83d'`),
    };
    const sendableLoneSurrogateCauseError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: `SyntaxError: Unexpected token '�'`,
    };
    const textlessMessageError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: Object.create(null),
    };
    const sendableTextlessMessageError = {
      code: GrpcStatus.INVALID_ARGUMENT,
      message: 'Internal server error',
    };
    const nonStringMessageCases = [
      [
        'a list of messages',
        loneSurrogateListError,
        sendableLoneSurrogateListError,
      ],
      [
        'an Error as the message',
        loneSurrogateCauseError,
        sendableLoneSurrogateCauseError,
      ],
      [
        'a message without text',
        textlessMessageError,
        sendableTextlessMessageError,
      ],
    ] as const;

    const createCall = () => ({
      request: {},
      metadata: {},
      write: vi.fn(() => true),
      end: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    });

    it.each([
      ['a string', stringError, sendableStringError],
      ['a lone surrogate', loneSurrogateError, sendableLoneSurrogateError],
      ...nonStringMessageCases,
    ])(
      'should send a unary call an error with %s that grpc-js can send',
      async (_, error, sendableError) => {
        const callback = vi.fn();

        await server.createUnaryServiceMethod(() => throwError(() => error))(
          createCall(),
          callback,
        );

        expect(callback).toHaveBeenCalledExactlyOnceWith(sendableError);
      },
    );

    it.each([
      ['a string', stringError, sendableStringError],
      ['a lone surrogate', loneSurrogateError, sendableLoneSurrogateError],
      ...nonStringMessageCases,
    ])(
      'should emit a response stream an error with %s that grpc-js can send',
      async (_, error, sendableError) => {
        const call = createCall();

        await server.createStreamServiceMethod(() => throwError(() => error))(
          call,
          vi.fn(),
        );

        expect(call.emit).toHaveBeenCalledExactlyOnceWith(
          'error',
          sendableError,
        );
      },
    );

    it.each(nonStringMessageCases)(
      'should give grpc-js an error with %s whose status message it can encode',
      async (_, error) => {
        const callback = vi.fn();

        await server.createUnaryServiceMethod(() => throwError(() => error))(
          createCall(),
          callback,
        );

        // As grpc-js does in serverErrorToStatus() and sendStatus()
        const [sentError] = callback.mock.calls[0];
        expect(() => encodeURI(sentError.message)).not.toThrow();
      },
    );

    it('should send a client stream call an error that grpc-js can send', async () => {
      const callback = vi.fn();

      await server.createRequestStreamMethod(
        () => throwError(() => stringError),
        false,
      )(createCall() as any, callback);

      expect(callback).toHaveBeenCalledExactlyOnceWith(
        sendableStringError,
        null,
      );
    });

    it('should send a stream call an error that grpc-js can send', async () => {
      const callback = vi.fn();
      const call = createCall();
      const handler = async () => throwError(() => loneSurrogateError);

      await server.createStreamCallMethod(handler, false)(
        call as any,
        callback,
      );
      await server.createStreamCallMethod(handler, true)(call as any, callback);

      expect(callback).toHaveBeenCalledExactlyOnceWith(
        sendableLoneSurrogateError,
        null,
      );
      expect(call.emit).toHaveBeenCalledExactlyOnceWith(
        'error',
        sendableLoneSurrogateError,
      );
    });

    it.each([
      ['a plain object', { 'x-trace': '1' }],
      ['a string', 'x-trace: 1'],
      ['an array', [['x-trace', '1']]],
    ])(
      'should leave out metadata that is %s, which grpc-js cannot clone',
      async (_, metadata) => {
        const callback = vi.fn();
        const call = createCall();
        const error = { code: GrpcStatus.NOT_FOUND, message: 'gone', metadata };

        await server.createUnaryServiceMethod(() => throwError(() => error))(
          createCall(),
          callback,
        );
        await server.createStreamServiceMethod(() => throwError(() => error))(
          call,
          vi.fn(),
        );

        const sendable = { code: GrpcStatus.NOT_FOUND, message: 'gone' };
        expect(callback.mock.calls[0][0]).toStrictEqual({
          ...sendable,
          details: undefined,
        });
        expect(call.emit.mock.calls[0][1]).not.toHaveProperty('metadata');
        // As grpc-js does in sendStatus()
        expect(() =>
          (callback.mock.calls[0][0] as any).metadata?.clone(),
        ).not.toThrow();
      },
    );

    it('should keep metadata that is a "Metadata"', async () => {
      const callback = vi.fn();
      const metadata = new Metadata();
      metadata.set('x-trace', '1');
      const error = { code: GrpcStatus.NOT_FOUND, message: 'gone', metadata };

      await server.createUnaryServiceMethod(() => throwError(() => error))(
        createCall(),
        callback,
      );

      expect(callback.mock.calls[0][0]).toBe(error);
    });

    it('should send an error that grpc-js can send as it is', async () => {
      const callback = vi.fn();
      const error = new Error('well-formed 😀');

      await server.createUnaryServiceMethod(() => throwError(() => error))(
        createCall(),
        callback,
      );

      expect(callback.mock.calls[0][0]).toBe(error);
    });
  });

  describe('when a response stream emits null', () => {
    const nullResponseError = {
      code: GrpcStatus.INTERNAL,
      details: 'The handler emitted a null response',
    };

    // An object mode stream, like a grpc-js call: "write(null)" throws
    function createCall({ highWaterMark = 16 } = {}) {
      const written: unknown[] = [];
      const errors: unknown[] = [];
      const pendingWrites: Array<() => void> = [];
      const call = Object.assign(
        new Writable({
          objectMode: true,
          highWaterMark,
          write(chunk, _encoding, callback) {
            written.push(chunk);
            pendingWrites.push(callback);
          },
        }),
        { request: {}, metadata: {} },
      );
      call.on('error', err => errors.push(err));
      const flush = () => pendingWrites.splice(0).forEach(write => write());
      return { call, written, errors, flush };
    }

    it('should fail the call instead of writing null', async () => {
      const { call, written, errors } = createCall();

      await server.createStreamServiceMethod(() => of('a', null, 'b'))(
        call,
        vi.fn(),
      );

      expect(written).toEqual(['a']);
      expect(errors).toEqual([nullResponseError]);
    });

    it('should fail the call once the responses before null are written', async () => {
      const { call, written, errors, flush } = createCall({
        highWaterMark: 1,
      });
      const subject = new Subject<string | null>();

      const result = server.createStreamServiceMethod(() => subject)(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      subject.next('a');
      subject.next('b');
      subject.next(null);
      flush();
      expect(errors).toEqual([]);
      flush();
      await result;

      expect(written).toEqual(['a', 'b']);
      expect(errors).toEqual([nullResponseError]);
    });
  });

  describe('when a response stream emits a promise', () => {
    // What an interceptor `map(async data => data)` emits. Writing the
    // promise itself is not the response.
    function createCall() {
      return {
        request: {},
        metadata: {},
        write: vi.fn(() => true),
        end: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
      };
    }

    it('should write resolved values in emission order', async () => {
      const call = createCall();
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });

      const result = server.createStreamServiceMethod(() =>
        of(slow, Promise.resolve({ n: 2 }), { n: 3 }),
      )(call, vi.fn());
      await new Promise(resolve => setImmediate(resolve));
      expect(call.write).not.toHaveBeenCalled();

      resolveSlow({ n: 1 });
      await result;

      expect(call.write.mock.calls).toEqual([
        [{ n: 1 }],
        [{ n: 2 }],
        [{ n: 3 }],
      ]);
      expect(call.end).toHaveBeenCalled();
      expect(call.emit).not.toHaveBeenCalled();
    });

    it('should write a plain value in the turn it is emitted when no promise is pending', async () => {
      const call = createCall();
      const subject = new Subject<{ n: number }>();

      const result = server.createStreamServiceMethod(() => subject)(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      subject.next({ n: 1 });

      expect(call.write).toHaveBeenCalledExactlyOnceWith({ n: 1 });
      subject.complete();
      await result;
    });

    it('should fail a later rejection without leaving it unhandled', async () => {
      const call = createCall();
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });
      const loggerErrorSpy = vi
        .spyOn((server as any).logger, 'error')
        .mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      try {
        const result = server.createStreamServiceMethod(() =>
          of(slow, Promise.reject(new Error('queued rejection'))),
        )(call, vi.fn());
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled).toEqual([]);

        resolveSlow({ n: 1 });
        await result;
        await new Promise(resolve => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(call.write.mock.calls).toEqual([[{ n: 1 }]]);
      expect(call.emit).toHaveBeenCalledExactlyOnceWith('error', internalError);
      expect(loggerErrorSpy).toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    });

    it('should fail the call when a response promise rejects', async () => {
      const call = createCall();
      const error = new Error('enrich failed');
      const loggerErrorSpy = vi
        .spyOn((server as any).logger, 'error')
        .mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      try {
        await server.createStreamServiceMethod(() =>
          of({ n: 1 }).pipe(
            map(async () => {
              throw error;
            }),
          ),
        )(call, vi.fn());
        await new Promise(resolve => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(call.write).not.toHaveBeenCalled();
      expect(call.emit).toHaveBeenCalledExactlyOnceWith('error', internalError);
      expect(loggerErrorSpy).toHaveBeenCalledWith(error);
      expect(unhandled).toEqual([]);
    });

    it('should fail when a response promise resolves to null', async () => {
      const call = createCall();

      await server.createStreamServiceMethod(() => of(Promise.resolve(null)))(
        call,
        vi.fn(),
      );

      expect(call.write).not.toHaveBeenCalled();
      expect(call.emit).toHaveBeenCalledExactlyOnceWith('error', {
        code: GrpcStatus.INTERNAL,
        details: 'The handler emitted a null response',
      });
    });

    it('should not write a value that resolves after the client cancels', async () => {
      const call = Object.assign(new EventEmitter(), {
        request: {},
        metadata: {},
        write: vi.fn(() => true),
        end: vi.fn(),
      });
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });

      const result = server.createStreamServiceMethod(() => of(slow))(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      call.emit('cancelled');
      resolveSlow({ n: 1 });
      await result;
      await new Promise(resolve => setImmediate(resolve));

      expect(call.write).not.toHaveBeenCalled();
    });

    it('should write every value waiting behind a pending promise', async () => {
      const call = createCall();
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });
      const values = Array.from({ length: 5000 }, (_, n) => ({ n: n + 1 }));

      const result = server.createStreamServiceMethod(() =>
        of(slow, ...values),
      )(call, vi.fn());
      await new Promise(resolve => setImmediate(resolve));
      expect(call.write).not.toHaveBeenCalled();

      resolveSlow({ n: 0 });
      await result;

      expect(call.write).toHaveBeenCalledTimes(5001);
      expect(call.write).toHaveBeenNthCalledWith(1, { n: 0 });
      expect(call.write).toHaveBeenLastCalledWith({ n: 5000 });
      expect(call.end).toHaveBeenCalled();
      expect(call.emit).not.toHaveBeenCalled();
    });

    it('should fail the call after the messages before an error are written', async () => {
      const call = createCall();
      const error = { code: GrpcStatus.NOT_FOUND, details: 'Not found' };

      await server.createStreamServiceMethod(() =>
        concat(
          of(Promise.resolve({ n: 1 }), { n: 2 }),
          throwError(() => error),
        ),
      )(call, vi.fn());

      expect(call.write.mock.calls).toEqual([[{ n: 1 }], [{ n: 2 }]]);
      expect(call.emit).toHaveBeenCalledExactlyOnceWith('error', error);
    });

    describe('when the queue is spliced', () => {
      // Patched by hand, as vi.spyOn() calls splice() itself
      const splice = Array.prototype.splice;
      let moved: number;
      let removed: unknown[];

      beforeEach(() => {
        moved = 0;
        removed = [];
        Array.prototype.splice = function (
          this: unknown[],
          start: number,
          deleteCount: number,
        ) {
          moved += Math.max(this.length - start - deleteCount, 0);
          const items = splice.call(this, start, deleteCount);
          removed.push(...items);
          return items;
        };
      });
      afterEach(() => {
        Array.prototype.splice = splice;
      });

      it('should write promises that settle one by one in linear time', async () => {
        // Removing each one would move the values queued behind it, which
        // takes time quadratic in the number of promises
        const values = Array.from({ length: 2000 }, (_, n) => ({ n }));
        const call = createCall();

        await server.createStreamServiceMethod(() =>
          of(...values).pipe(map(async value => value)),
        )(call, vi.fn());
        Array.prototype.splice = splice;

        expect(call.write).toHaveBeenCalledTimes(2000);
        expect(moved).toBeLessThan(2 * values.length);
      });

      it('should release the written values of a queue that never empties', async () => {
        const call = createCall();
        const subject = new Subject<Promise<{ n: number }>>();
        const result = server.createStreamServiceMethod(() => subject)(
          call,
          vi.fn(),
        );
        await new Promise(resolve => setImmediate(resolve));

        let settlePrevious = () => {};
        for (let n = 0; n < 100; n++) {
          let settle = () => {};
          subject.next(new Promise(resolve => (settle = () => resolve({ n }))));
          settlePrevious();
          settlePrevious = settle;
          await new Promise(resolve => setImmediate(resolve));
        }
        const released = removed.filter(
          item => item instanceof Object && 'settled' in item,
        ).length;
        Array.prototype.splice = splice;
        subject.complete();
        settlePrevious();
        await result;

        expect(call.write).toHaveBeenCalledTimes(100);
        expect(released).toBeGreaterThanOrEqual(50);
      });
    });

    it('should stop reading requests once as many responses wait as the call buffers', async () => {
      const call = {
        ...createCall(),
        writableHighWaterMark: 3,
        pause: vi.fn(),
        resume: vi.fn(),
      };
      const settles: Array<() => void> = [];
      const deferred = (n: number) =>
        new Promise(resolve => settles.push(() => resolve({ n })));
      const subject = new Subject<unknown>();

      const result = server.createRequestStreamMethod(() => subject, true)(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      subject.next(deferred(1));
      subject.next(deferred(2));
      settles[0]();
      await new Promise(resolve => setImmediate(resolve));
      // The written response does not count
      subject.next(deferred(3));
      expect(call.pause).not.toHaveBeenCalled();
      subject.next(deferred(4));
      expect(call.pause).toHaveBeenCalledOnce();
      const [, drain] = call.on.mock.calls.find(
        ([event]: [string]) => event === 'drain',
      )!;
      drain();
      expect(call.resume).not.toHaveBeenCalled();

      settles.slice(1).forEach(settle => settle());
      subject.complete();
      await result;

      expect(call.write.mock.calls).toEqual([
        [{ n: 1 }],
        [{ n: 2 }],
        [{ n: 3 }],
        [{ n: 4 }],
      ]);
      expect(call.resume).toHaveBeenCalledOnce();
    });

    it('should stop reading requests when a settled promise fills the call', async () => {
      const call = {
        ...createCall(),
        write: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
        pause: vi.fn(),
        resume: vi.fn(),
      };

      const result = server.createRequestStreamMethod(
        () => of(Promise.resolve({ n: 1 }), Promise.resolve({ n: 2 })),
        true,
      )(call, vi.fn());
      await new Promise(resolve => setImmediate(resolve));

      expect(call.write.mock.calls).toEqual([[{ n: 1 }]]);
      expect(call.pause).toHaveBeenCalledOnce();
      expect(call.end).not.toHaveBeenCalled();

      const [, drain] = call.on.mock.calls.find(
        ([event]: [string]) => event === 'drain',
      )!;
      drain();
      await result;

      expect(call.write.mock.calls).toEqual([[{ n: 1 }], [{ n: 2 }]]);
      expect(call.resume).toHaveBeenCalledOnce();
      expect(call.end).toHaveBeenCalled();
    });

    it('should write a promise that settles after the call drains', async () => {
      const call = {
        ...createCall(),
        write: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
      };
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });

      const result = server.createStreamServiceMethod(() => of({ n: 0 }, slow))(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      const [, drain] = call.on.mock.calls.find(
        ([event]: [string]) => event === 'drain',
      )!;
      drain();
      expect(call.write.mock.calls).toEqual([[{ n: 0 }]]);

      resolveSlow({ n: 1 });
      await result;

      expect(call.write.mock.calls).toEqual([[{ n: 0 }], [{ n: 1 }]]);
      expect(call.end).toHaveBeenCalled();
    });

    it('should read requests again after the call drains while a promise is pending', async () => {
      // The pending response may wait for a later request
      const call = {
        ...createCall(),
        write: vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
        writableHighWaterMark: 16,
        pause: vi.fn(),
        resume: vi.fn(),
      };
      let resolveSlow: (value: { n: number }) => void = () => undefined;
      const slow = new Promise<{ n: number }>(resolve => {
        resolveSlow = resolve;
      });
      const subject = new Subject<unknown>();

      const result = server.createRequestStreamMethod(() => subject, true)(
        call,
        vi.fn(),
      );
      await new Promise(resolve => setImmediate(resolve));
      subject.next({ n: 0 });
      expect(call.pause).toHaveBeenCalledOnce();
      subject.next(slow);
      const [, drain] = call.on.mock.calls.find(
        ([event]: [string]) => event === 'drain',
      )!;
      drain();
      expect(call.resume).toHaveBeenCalledOnce();

      resolveSlow({ n: 1 });
      subject.complete();
      await result;

      expect(call.write.mock.calls).toEqual([[{ n: 0 }], [{ n: 1 }]]);
      expect(call.end).toHaveBeenCalled();
    });

    it('should log a rejection that settles after the client cancels', async () => {
      const call = Object.assign(new EventEmitter(), {
        request: {},
        metadata: {},
        write: vi.fn(() => true),
        end: vi.fn(),
      });
      const error = new Error('late rejection');
      let rejectSlow: (err: Error) => void = () => undefined;
      const slow = new Promise<never>((_, reject) => {
        rejectSlow = reject;
      });
      const loggerErrorSpy = vi
        .spyOn((server as any).logger, 'error')
        .mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      try {
        const result = server.createStreamServiceMethod(() => of(slow))(
          call,
          vi.fn(),
        );
        await new Promise(resolve => setImmediate(resolve));
        call.emit('cancelled');
        rejectSlow(error);
        await result;
        await new Promise(resolve => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(call.write).not.toHaveBeenCalled();
      expect(loggerErrorSpy).toHaveBeenCalledWith(error);
      expect(unhandled).toEqual([]);
    });

    it('should write a bidirectional response promise in order', async () => {
      const call = createCall();

      await server.createRequestStreamMethod(
        () => of(Promise.resolve({ n: 4 }), { n: 5 }),
        true,
      )(call, vi.fn());

      expect(call.write.mock.calls).toEqual([[{ n: 4 }], [{ n: 5 }]]);
      expect(call.emit).not.toHaveBeenCalled();
    });
  });

  describe('loadProto', () => {
    describe('when proto is invalid', () => {
      it('should throw InvalidProtoDefinitionException', () => {
        const invalidServer = new ServerGrpc({
          protoPath: '/nonexistent/invalid.proto',
          package: 'test',
        });
        (invalidServer as any).logger = new NoopLogger();
        expect(() => invalidServer.loadProto()).toThrow(
          InvalidProtoDefinitionException,
        );
      });
    });
  });

  describe('createClient', () => {
    it('should not write the message size limits into the given "channelOptions"', async () => {
      const channelOptions = { 'grpc.primary_user_agent': 'app' };
      const limited = new ServerGrpc({
        protoPath: join(import.meta.dirname, './test.proto'),
        package: 'test',
        url: 'localhost:0',
        channelOptions,
        maxReceiveMessageLength: 1024,
      });

      const grpcServer = await limited.createClient();
      grpcServer.forceShutdown();

      expect(channelOptions).toEqual({ 'grpc.primary_user_agent': 'app' });
    });

    // grpc-js takes the limit whenever the key is there, and no size compares
    // greater than these, so there would be no limit
    it.each([undefined, null, NaN, '16mb'])(
      'should leave out a receive limit of %o, for the default of grpc-js',
      async receiveLimit => {
        const limited = new ServerGrpc({
          protoPath: join(import.meta.dirname, './test.proto'),
          package: 'test',
          url: 'localhost:0',
          channelOptions: {
            'grpc.max_receive_message_length': receiveLimit as any,
          },
        });

        const grpcServer = await limited.createClient();
        grpcServer.forceShutdown();

        expect(grpcServer.options).not.toHaveProperty(
          'grpc.max_receive_message_length',
        );
      },
    );

    it.each([1024, -1, '1024'])(
      'should keep a receive limit of %o',
      async receiveLimit => {
        const limited = new ServerGrpc({
          protoPath: join(import.meta.dirname, './test.proto'),
          package: 'test',
          url: 'localhost:0',
          channelOptions: {
            'grpc.max_receive_message_length': receiveLimit as any,
          },
        });

        const grpcServer = await limited.createClient();
        grpcServer.forceShutdown();

        expect(grpcServer.options['grpc.max_receive_message_length']).toBe(
          receiveLimit,
        );
      },
    );
  });

  describe('close', () => {
    it('should call "forceShutdown" by default', async () => {
      const grpcClient = {
        forceShutdown: vi.fn(),
        tryShutdown: vi.fn(cb => cb()),
      };
      untypedServer.grpcClient = grpcClient;
      await server.close();
      expect(grpcClient.forceShutdown).toHaveBeenCalled();
      expect(grpcClient.tryShutdown).not.toHaveBeenCalled();
    });

    it('should call "forceShutdown" when "gracefulShutdown" is false', async () => {
      const grpcClient = {
        forceShutdown: vi.fn(),
        tryShutdown: vi.fn(cb => cb()),
      };
      untypedServer.grpcClient = grpcClient;
      untypedServer.options.gracefulShutdown = false;
      await server.close();
      expect(grpcClient.forceShutdown).toHaveBeenCalled();
      expect(grpcClient.tryShutdown).not.toHaveBeenCalled();
    });

    it('should call "tryShutdown" when "gracefulShutdown" is true', async () => {
      const grpcClient = {
        forceShutdown: vi.fn(),
        tryShutdown: vi.fn(cb => cb()),
      };
      untypedServer.grpcClient = grpcClient;
      untypedServer.options.gracefulShutdown = true;
      await server.close();
      expect(grpcClient.forceShutdown).not.toHaveBeenCalled();
      expect(grpcClient.tryShutdown).toHaveBeenCalled();
    });

    it('should nullify grpcClient even if tryShutdown fails', async () => {
      const grpcClient = {
        forceShutdown: vi.fn(),
        tryShutdown: vi
          .fn()
          .mockImplementation((cb: (err: Error) => void) =>
            cb(new Error('shutdown failed')),
          ),
      };
      untypedServer.grpcClient = grpcClient;
      untypedServer.options.gracefulShutdown = true;

      await server.close().catch(() => {});

      expect(untypedServer.grpcClient).toBeNull();
    });

    describe('bounded gracePeriod shutdown', () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it('should clear timer and resolve when tryShutdown completes before gracePeriod', async () => {
        vi.useFakeTimers();
        let capturedCb: ((err?: Error) => void) | undefined;
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn((cb: (err?: Error) => void) => {
            capturedCb = cb;
          }),
        };
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 500;

        const closePromise = server.close();
        expect(vi.getTimerCount()).toBe(1);

        capturedCb!();
        await closePromise;

        expect(vi.getTimerCount()).toBe(0);
        expect(grpcClient.forceShutdown).not.toHaveBeenCalled();
        expect(untypedServer.grpcClient).toBeNull();
      });

      it('should not leak a timer when tryShutdown invokes its callback synchronously', async () => {
        vi.useFakeTimers();
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn((cb: () => void) => cb()),
        };
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 500;

        await server.close();

        expect(vi.getTimerCount()).toBe(0);
        expect(grpcClient.forceShutdown).not.toHaveBeenCalled();
      });

      it('should warn, call forceShutdown, resolve on timeout, and ignore late callbacks', async () => {
        vi.useFakeTimers();
        let capturedCb: ((err?: Error) => void) | undefined;
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn((cb: (err?: Error) => void) => {
            capturedCb = cb;
          }),
        };
        const logger = new NoopLogger();
        const warnSpy = vi.spyOn(logger, 'warn');
        const errorSpy = vi.spyOn(logger, 'error');
        untypedServer.logger = logger;
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 500;

        let settled = false;
        const closePromise = server.close().then(() => {
          settled = true;
        });

        await vi.advanceTimersByTimeAsync(499);
        expect(settled).toBe(false);
        expect(grpcClient.forceShutdown).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await closePromise;

        expect(settled).toBe(true);
        expect(warnSpy).toHaveBeenCalledOnce();
        expect(warnSpy.mock.calls[0][0]).toContain('500ms');
        expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();

        capturedCb!(new Error('late error'));
        expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();
        expect(errorSpy).not.toHaveBeenCalled();
      });

      it.each([undefined, null, NaN, 'invalid', {}])(
        'should fall back to DEFAULT_GRACE_PERIOD (10000ms) when gracePeriod is %o',
        async invalidGracePeriod => {
          vi.useFakeTimers();
          const grpcClient = {
            forceShutdown: vi.fn(),
            tryShutdown: vi.fn(),
          };
          untypedServer.logger = new NoopLogger();
          untypedServer.grpcClient = grpcClient;
          untypedServer.options.gracefulShutdown = true;
          untypedServer.options.gracePeriod = invalidGracePeriod as any;

          const closePromise = server.close();

          await vi.advanceTimersByTimeAsync(9999);
          expect(grpcClient.forceShutdown).not.toHaveBeenCalled();

          await vi.advanceTimersByTimeAsync(1);
          await closePromise;
          expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();
        },
      );

      it('should coerce numeric string gracePeriod and cap values above MAX_TIMEOUT', async () => {
        vi.useFakeTimers();
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn(),
        };
        untypedServer.logger = new NoopLogger();
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = '250' as any;

        const closePromise = server.close();
        await vi.advanceTimersByTimeAsync(249);
        expect(grpcClient.forceShutdown).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await closePromise;
        expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();

        expect(untypedServer.getGracePeriod()).toBe(250);
        untypedServer.options.gracePeriod = Infinity;
        expect(untypedServer.getGracePeriod()).toBe(2 ** 31 - 1);
      });

      // A blank string reads as 0, as on the other transports
      it.each([0, -50, '', '   '])(
        'should call forceShutdown immediately without tryShutdown when gracePeriod is %o',
        async gracePeriod => {
          const grpcClient = {
            forceShutdown: vi.fn(),
            tryShutdown: vi.fn(),
          };
          untypedServer.grpcClient = grpcClient;
          untypedServer.options.gracefulShutdown = true;
          untypedServer.options.gracePeriod = gracePeriod;

          await server.close();

          expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();
          expect(grpcClient.tryShutdown).not.toHaveBeenCalled();
        },
      );

      it('should clear timer, call forceShutdown, and reject when tryShutdown fails before deadline', async () => {
        vi.useFakeTimers();
        const shutdownError = new Error('shutdown failed');
        let capturedCb: ((err?: Error) => void) | undefined;
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn((cb: (err?: Error) => void) => {
            capturedCb = cb;
          }),
        };
        const logger = new NoopLogger();
        const errorSpy = vi.spyOn(logger, 'error');
        untypedServer.logger = logger;
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 5000;

        const closePromise = server.close();
        capturedCb!(shutdownError);

        await expect(closePromise).rejects.toThrow(shutdownError);
        expect(vi.getTimerCount()).toBe(0);
        expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();
        // close() rejects with the error, so it is not logged as well
        expect(errorSpy).not.toHaveBeenCalled();
      });

      it('should call forceShutdown and reject when tryShutdown throws synchronously', async () => {
        vi.useFakeTimers();
        const syncError = new Error('sync shutdown failure');
        const grpcClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn(() => {
            throw syncError;
          }),
        };
        const logger = new NoopLogger();
        const errorSpy = vi.spyOn(logger, 'error');
        untypedServer.logger = logger;
        untypedServer.grpcClient = grpcClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 5000;

        await expect(server.close()).rejects.toThrow(syncError);
        expect(vi.getTimerCount()).toBe(0);
        expect(grpcClient.forceShutdown).toHaveBeenCalledOnce();
        expect(errorSpy).not.toHaveBeenCalled();
      });

      it('should coalesce concurrent close calls and preserve a subsequent client', async () => {
        let capturedCb: ((err?: Error) => void) | undefined;
        const firstClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn((cb: (err?: Error) => void) => {
            capturedCb = cb;
          }),
        };
        const secondClient = {
          forceShutdown: vi.fn(),
          tryShutdown: vi.fn(),
        };
        untypedServer.grpcClient = firstClient;
        untypedServer.options.gracefulShutdown = true;
        untypedServer.options.gracePeriod = 5000;

        const close1 = server.close();
        const close2 = server.close();
        untypedServer.grpcClient = secondClient;

        expect(firstClient.tryShutdown).toHaveBeenCalledOnce();

        let bothResolved = false;
        const allClosed = Promise.all([close1, close2]).then(() => {
          bothResolved = true;
        });

        await Promise.resolve();
        expect(bothResolved).toBe(false);

        capturedCb!();
        await allClosed;

        expect(bothResolved).toBe(true);
        expect(untypedServer.grpcClient).toBe(secondClient);
      });
    });
  });

  describe('deserialize', () => {
    it(`should return parsed json`, () => {
      const obj = { test: 'test' };
      expect(server.deserialize(obj)).toEqual(JSON.parse(JSON.stringify(obj)));
    });
    it(`should not parse argument if it is not an object`, () => {
      const content = 'test';
      expect(server.deserialize(content)).toBe(content);
    });
  });

  describe('proto interfaces parser should account for package namespaces', () => {
    it('should parse multi-level proto package tree"', () => {
      const grpcPkg = {
        A: {
          C: {
            E: {
              service: {
                serviceName: {},
              },
            },
          },
        },
        B: {
          D: {
            service: {
              serviceName: {},
            },
          },
        },
      };
      const svcs = server.getServiceNames(grpcPkg);
      expect(svcs.length).toBe(2);
      expect(svcs[0].name).toBe('A.C.E');
      expect(svcs[1].name).toBe('B.D');
    });
    it('should parse single level proto package tree"', () => {
      const grpcPkg = {
        A: {
          service: {
            serviceName: {},
          },
        },
        B: {
          service: {
            serviceName: {},
          },
        },
      };
      const services = server.getServiceNames(grpcPkg);
      expect(services.length).toBe(2);
      expect(services[0].name).toBe('A');
      expect(services[1].name).toBe('B');
    });
  });

  describe('addHandler', () => {
    const callback = () => {},
      pattern = { test: 'test pattern' };

    it(`should add handler`, () => {
      vi.spyOn(server as any, 'messageHandlers', 'get').mockReturnValue({
        set() {},
      });

      const messageHandlersSetSpy = vi.spyOn(
        untypedServer.messageHandlers,
        'set',
      );
      server.addHandler(pattern, callback as any);

      expect(messageHandlersSetSpy).toHaveBeenCalled();
      expect(messageHandlersSetSpy.mock.calls[0][0]).toBe(
        JSON.stringify(pattern),
      );
    });
  });

  describe('lookupPackage', () => {
    it('should return root package in case package name is not defined', () => {
      const root = {};

      expect(server.lookupPackage(root, undefined!)).toBe(root);
      expect(server.lookupPackage(root, '')).toBe(root);
    });

    it('should return nested package when fully resolvable', () => {
      const root = { a: { b: { service: {} } } };

      expect(server.lookupPackage(root, 'a.b.service')).toBe(root.a.b.service);
    });

    it('should return undefined when a namespace segment is missing', () => {
      const root = { a: { c: {} } };

      expect(server.lookupPackage(root, 'a.b.c')).toBeUndefined();
    });
  });
});
