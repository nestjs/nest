import { Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { expect } from 'chai';
import { EventEmitter } from 'events';
import { join } from 'path';
import { Observable, of, Subject, throwError } from 'rxjs';
import * as sinon from 'sinon';
import { Writable } from 'stream';
import { ClientGrpcProxy } from '../../client';
import { InvalidGrpcPackageException } from '../../errors/invalid-grpc-package.exception';
import { InvalidGrpcServiceException } from '../../errors/invalid-grpc-service.exception';
import { InvalidProtoDefinitionException } from '../../errors/invalid-proto-definition.exception';
import * as grpcHelpers from '../../helpers/grpc-helpers';

class NoopLogger extends Logger {
  log(message: any, context?: string): void {}
  error(message: any, trace?: string, context?: string): void {}
  warn(message: any, context?: string): void {}
}

class GrpcService {
  test = null;
  test2 = null;
}

describe('ClientGrpcProxy', () => {
  let client: ClientGrpcProxy;
  let untypedClient: any;
  let clientMulti: ClientGrpcProxy;

  beforeEach(() => {
    client = new ClientGrpcProxy({
      protoPath: join(__dirname, './test.proto'),
      package: 'test',
    });
    untypedClient = client as any;

    clientMulti = new ClientGrpcProxy({
      protoPath: ['test.proto', 'test2.proto'],
      package: ['test', 'test2'],
      loader: {
        includeDirs: [join(__dirname, '.')],
      },
    });
  });

  describe('getService', () => {
    describe('when "grpcClient[name]" is nil', () => {
      it('should throw "InvalidGrpcServiceException"', () => {
        untypedClient.grpcClient = {};
        expect(() => client.getService('test')).to.throw(
          InvalidGrpcServiceException,
        );
      });

      it('should throw "InvalidGrpcServiceException" (multiple proto)', () => {
        (clientMulti as any).grpcClient = {};

        expect(() => clientMulti.getService('test')).to.throw(
          InvalidGrpcServiceException,
        );

        expect(() => clientMulti.getService('test2')).to.throw(
          InvalidGrpcServiceException,
        );
      });
    });
    describe('when "grpcClient[name]" is not nil', () => {
      it('should create grpcService', () => {
        untypedClient.grpcClients[0] = {
          test: GrpcService,
        };
        expect(() => client.getService('test')).to.not.throw(
          InvalidGrpcServiceException,
        );
      });

      describe('when "grpcClient[name]" is not nil (multiple proto)', () => {
        it('should create grpcService', () => {
          (clientMulti as any).grpcClients[0] = {
            test: GrpcService,
            test2: GrpcService,
          };
          expect(() => clientMulti.getService('test')).to.not.throw(
            InvalidGrpcServiceException,
          );
          expect(() => clientMulti.getService('test2')).to.not.throw(
            InvalidGrpcServiceException,
          );
        });
      });
    });
  });

  describe('createServiceMethod', () => {
    const methodName = 'test';
    describe('when method is a response stream', () => {
      it('should call "createStreamServiceMethod"', () => {
        const cln = { [methodName]: { responseStream: true } };
        const spy = sinon.spy(client, 'createStreamServiceMethod');
        client.createServiceMethod(cln, methodName);

        expect(spy.called).to.be.true;
      });
    });
    describe('when method is not a response stream', () => {
      it('should call "createUnaryServiceMethod"', () => {
        const cln = { [methodName]: { responseStream: false } };
        const spy = sinon.spy(client, 'createUnaryServiceMethod');
        client.createServiceMethod(cln, methodName);

        expect(spy.called).to.be.true;
      });
    });
  });

  describe('createStreamServiceMethod', () => {
    it('should return observable', () => {
      const methodKey = 'method';
      const fn = client.createStreamServiceMethod(
        { [methodKey]: {} },
        methodKey,
      );
      expect(fn()).to.be.instanceof(Observable);
    });
    describe('on subscribe', () => {
      const methodName = 'm';
      const obj = { [methodName]: () => ({ on: (type, fn) => fn() }) };

      let stream$: Observable<any>;

      beforeEach(() => {
        stream$ = client.createStreamServiceMethod(obj, methodName)();
      });

      it('should call native method', () => {
        const spy = sinon.spy(obj, methodName);
        stream$.subscribe({
          next: () => ({}),
          error: () => ({}),
        });

        expect(spy.called).to.be.true;
      });
    });

    describe('when stream request', () => {
      const methodName = 'm';
      const writeSpy = sinon.spy();
      const obj = {
        [methodName]: () => ({ on: (type, fn) => fn(), write: writeSpy }),
      };

      let stream$: Observable<any>;
      let upstream: Subject<unknown>;

      beforeEach(() => {
        upstream = new Subject();
        (obj[methodName] as any).requestStream = true;
        stream$ = client.createStreamServiceMethod(obj, methodName)(upstream);
      });

      it('should subscribe to request upstream', () => {
        const upstreamSubscribe = sinon.spy(upstream, 'subscribe');
        stream$.subscribe({
          next: () => ({}),
          error: () => ({}),
        });
        upstream.next({ test: true });

        expect(writeSpy.called).to.be.true;
        expect(upstreamSubscribe.called).to.be.true;
      });
    });

    describe('flow-control', () => {
      const methodName = 'm';
      type EvtCallback = (...args: any[]) => void;
      let callMock: {
        on: (type: string, fn: EvtCallback) => void;
        cancel: sinon.SinonSpy;
        finished: boolean;
        destroy: sinon.SinonSpy;
        removeAllListeners: sinon.SinonSpy;
      };
      let eventCallbacks: { [type: string]: EvtCallback };
      let obj, dataSpy, errorSpy, completeSpy;

      let stream$: Observable<any>;

      beforeEach(() => {
        dataSpy = sinon.spy();
        errorSpy = sinon.spy();
        completeSpy = sinon.spy();

        eventCallbacks = {};
        callMock = {
          on: (type, fn) => (eventCallbacks[type] = fn),
          cancel: sinon.spy(),
          finished: false,
          destroy: sinon.spy(),
          removeAllListeners: sinon.spy(),
        };
        obj = { [methodName]: () => callMock };
        stream$ = client.createStreamServiceMethod(obj, methodName)();
      });

      it('propagates server errors', () => {
        const err = new Error('something happened');
        stream$.subscribe({
          next: dataSpy,
          error: errorSpy,
          complete: completeSpy,
        });

        eventCallbacks.data('a');
        eventCallbacks.data('b');
        callMock.finished = true;
        eventCallbacks.error(err);
        eventCallbacks.data('c');

        expect(Object.keys(eventCallbacks).length).to.eq(3);
        expect(dataSpy.args).to.eql([['a'], ['b']]);
        expect(errorSpy.args[0][0]).to.eql(err);
        expect(completeSpy.called).to.be.false;
        expect(callMock.cancel.called).to.be.false;
      });

      it('handles client side cancel', () => {
        const grpcServerCancelErrMock = {
          details: 'Cancelled',
        };
        const subscription = stream$.subscribe({
          next: dataSpy,
          error: errorSpy,
        });

        eventCallbacks.data('a');
        eventCallbacks.data('b');
        subscription.unsubscribe();
        eventCallbacks.error(grpcServerCancelErrMock);
        eventCallbacks.end();
        eventCallbacks.data('c');

        expect(callMock.cancel.called, 'should call call.cancel()').to.be.true;
        expect(callMock.destroy.called, 'should call call.destroy()').to.be
          .true;
        expect(dataSpy.args).to.eql([['a'], ['b']]);
        expect(errorSpy.called, 'should not error if client canceled').to.be
          .false;
      });

      it('forwards an upstream error raised while subscribing and cancels the call', () => {
        const upstreamError = new Error('upstream error');
        // Like a grpc-js call, throws on an "error" event nobody listens to
        const duplexCall = Object.assign(new EventEmitter(), {
          write: sinon.spy(),
          end: sinon.spy(),
          cancel: sinon.spy(),
          finished: false,
        });
        const duplexObj = {
          [methodName]: Object.assign(() => duplexCall, {
            requestStream: true,
          }),
        };

        client
          .createStreamServiceMethod(
            duplexObj,
            methodName,
          )(throwError(() => upstreamError))
          .subscribe({ error: errorSpy });

        expect(errorSpy.calledOnceWithExactly(upstreamError)).to.be.true;
        expect(duplexCall.cancel.called).to.be.true;
      });
    });
  });

  describe('createUnaryServiceMethod', () => {
    it('should return observable', () => {
      const methodKey = 'method';
      const fn = client.createUnaryServiceMethod(
        { [methodKey]: {} },
        methodKey,
      );
      expect(fn()).to.be.instanceof(Observable);
    });
    describe('on subscribe', () => {
      const methodName = 'm';
      const obj = {
        [methodName]: callback => {
          callback(null, {});

          return {
            finished: true,
          };
        },
      };

      let stream$: Observable<any>;

      beforeEach(() => {
        stream$ = client.createUnaryServiceMethod(obj, methodName)();
      });

      it('should call native method', () => {
        const spy = sinon.spy(obj, methodName);
        stream$.subscribe({
          next: () => ({}),
          error: () => ({}),
        });

        expect(spy.called).to.be.true;
      });
    });
    describe('when stream request', () => {
      let clientCallback: (
        err: Error | null | undefined,
        response: any,
      ) => void;
      const writeSpy = sinon.spy();
      const methodName = 'm';

      const callMock = {
        cancel: sinon.spy(),
        finished: false,
        write: writeSpy,
      };

      const obj = {
        [methodName]: callback => {
          clientCallback = callback;
          return callMock;
        },
      };

      let stream$: Observable<any>;
      let upstream: Subject<unknown>;

      beforeEach(() => {
        upstream = new Subject();
        (obj[methodName] as any).requestStream = true;
        stream$ = client.createUnaryServiceMethod(obj, methodName)(upstream);
      });

      afterEach(() => {
        clientCallback(null, {});
      });

      it('should subscribe to request upstream', () => {
        const upstreamSubscribe = sinon.spy(upstream, 'subscribe');
        stream$.subscribe({
          next: () => ({}),
          error: () => ({}),
        });
        upstream.next({ test: true });

        expect(writeSpy.called).to.be.true;
        expect(upstreamSubscribe.called).to.be.true;
      });
    });

    describe('flow-control', () => {
      it('should cancel call on client unsubscribe', () => {
        const methodName = 'm';

        const dataSpy = sinon.spy();
        const errorSpy = sinon.spy();
        const completeSpy = sinon.spy();

        const callMock = {
          cancel: sinon.spy(),
          finished: false,
        };

        let handler: (error: any, data: any) => void;

        const obj = {
          [methodName]: (callback, ...args) => {
            handler = callback;

            return callMock;
          },
        };

        const stream$ = client.createUnaryServiceMethod(obj, methodName)();

        const subscription = stream$.subscribe({
          next: dataSpy,
          error: errorSpy,
          complete: completeSpy,
        });

        subscription.unsubscribe();
        handler!(null, 'a');

        expect(dataSpy.called).to.be.false;
        expect(errorSpy.called).to.be.false;
        expect(completeSpy.called).to.be.false;
        expect(callMock.cancel.called).to.be.true;
      });

      it('should cancel call on client unsubscribe case client streaming', () => {
        const methodName = 'm';

        const dataSpy = sinon.spy();
        const errorSpy = sinon.spy();
        const completeSpy = sinon.spy();
        const writeSpy = sinon.spy();

        const callMock = {
          cancel: sinon.spy(),
          finished: false,
          write: writeSpy,
        };

        let handler: (error: any, data: any) => void;
        const obj = {
          [methodName]: callback => {
            handler = callback;
            return callMock;
          },
        };

        (obj[methodName] as any).requestStream = true;
        const upstream: Subject<unknown> = new Subject();
        const stream$: Observable<any> = client.createUnaryServiceMethod(
          obj,
          methodName,
        )(upstream);

        const upstreamSubscribe = sinon.spy(upstream, 'subscribe');
        stream$.subscribe({
          next: () => ({}),
          error: () => ({}),
        });
        upstream.next({ test: true });

        const subscription = stream$.subscribe({
          next: dataSpy,
          error: errorSpy,
          complete: completeSpy,
        });

        subscription.unsubscribe();
        handler!(null, 'a');

        expect(dataSpy.called).to.be.false;
        expect(writeSpy.called).to.be.true;
        expect(errorSpy.called).to.be.false;
        expect(completeSpy.called).to.be.false;
        expect(callMock.cancel.called).to.be.true;
        expect(upstreamSubscribe.called).to.be.true;
      });
    });
  });

  describe('when the call answers in another async context', () => {
    const methodName = 'm';
    const storage = new AsyncLocalStorage<string>();
    let stores: (string | undefined)[];

    const subscribeAs = (store: string, stream$: Observable<unknown>) => {
      const record = () => stores.push(storage.getStore());
      storage.run(store, () =>
        stream$.subscribe({ next: record, error: record, complete: record }),
      );
    };

    beforeEach(() => {
      stores = [];
    });

    it('should notify the subscriber of a stream in its own context', () => {
      const call = Object.assign(new EventEmitter(), { finished: true });
      const obj = { [methodName]: () => call };

      subscribeAs(
        'subscriber',
        client.createStreamServiceMethod(obj, methodName)(),
      );
      storage.run('connection', () => {
        call.emit('data', {});
        call.emit('end');
      });
      expect(stores).to.deep.equal(['subscriber', 'subscriber']);
    });

    it('should notify the subscriber of a unary call in its own context', () => {
      let callback: (error: unknown, data?: unknown) => void;
      const obj = {
        [methodName]: (...args: any[]) => {
          callback = args[args.length - 1];
          return { finished: true };
        },
      };

      subscribeAs(
        'subscriber',
        client.createUnaryServiceMethod(obj, methodName)({}),
      );
      storage.run('connection', () => callback(null, {}));
      expect(stores).to.deep.equal(['subscriber', 'subscriber']);
    });

    it('should notify the subscriber of a client streaming call in its own context', () => {
      let callback: (error: unknown, data?: unknown) => void;
      const obj: any = {
        [methodName]: (...args: any[]) => {
          callback = args[args.length - 1];
          return { finished: true, write: () => true, end: () => {} };
        },
      };
      obj[methodName].requestStream = true;

      subscribeAs(
        'subscriber',
        client.createUnaryServiceMethod(obj, methodName)(new Subject()),
      );
      storage.run('connection', () => callback(new Error()));
      expect(stores).to.deep.equal(['subscriber']);
    });
  });

  describe('when the request stream emits null', () => {
    const nullRequestError = {
      code: 13,
      details: 'The request stream emitted a null value',
    };
    const methodName = 'm';

    // An object mode stream, like a grpc-js call: "write(null)" throws
    function createCall() {
      const written: unknown[] = [];
      return Object.assign(
        new Writable({
          objectMode: true,
          write(chunk, _encoding, callback) {
            written.push(chunk);
            callback();
          },
        }),
        { written, cancel: sinon.spy(), finished: false },
      );
    }

    (
      [
        ['a bidirectional call', 'createStreamServiceMethod', true],
        ['a client streaming call', 'createUnaryServiceMethod', false],
      ] as const
    ).forEach(([description, factory, responseStream]) => {
      describe(`on ${description}`, () => {
        let call: ReturnType<typeof createCall>;
        let callFn: (...args: unknown[]) => Observable<unknown>;
        let errorSpy: sinon.SinonSpy;

        beforeEach(() => {
          call = createCall();
          errorSpy = sinon.spy();
          const obj = {
            [methodName]: Object.assign(() => call, {
              requestStream: true,
              responseStream,
            }),
          };
          callFn = client[factory](obj, methodName);
        });

        it('should fail the call instead of writing null', () => {
          callFn(of('a', null, 'b')).subscribe({ error: errorSpy });

          expect(call.written).to.deep.equal(['a']);
          // The server must not take the rest of the stream for all of it
          expect(call.writableEnded).to.be.false;
          expect(errorSpy.calledOnce).to.be.true;
          expect(errorSpy.firstCall.args[0]).to.deep.include(nullRequestError);
          expect(call.cancel.called).to.be.true;
        });

        it('should unsubscribe from a request stream that emits null later', () => {
          const upstream = new Subject<string | null>();
          callFn(upstream).subscribe({ error: errorSpy });

          upstream.next('a');
          expect(errorSpy.called).to.be.false;
          upstream.next(null);

          expect(call.written).to.deep.equal(['a']);
          expect(errorSpy.firstCall.args[0]).to.deep.include(nullRequestError);
          expect(call.cancel.called).to.be.true;
          expect(upstream.observed).to.be.false;
        });

        it('should write the other values and end the call', () => {
          callFn(of('a', 'b')).subscribe({ error: errorSpy });

          expect(call.written).to.deep.equal(['a', 'b']);
          expect(call.writableEnded).to.be.true;
          expect(errorSpy.called).to.be.false;
        });
      });
    });
  });

  describe('createClients', () => {
    describe('when package does not exist', () => {
      it('should throw "InvalidGrpcPackageException"', () => {
        sinon.stub(client, 'lookupPackage').callsFake(() => null);
        untypedClient.logger = new NoopLogger();

        try {
          client.createClients();
        } catch (err) {
          expect(err).to.be.instanceof(InvalidGrpcPackageException);
        }
      });
    });
  });

  describe('loadProto', () => {
    describe('when proto is invalid', () => {
      it('should throw InvalidProtoDefinitionException', () => {
        const getPackageDefinitionStub = sinon.stub(
          grpcHelpers,
          'getGrpcPackageDefinition' as any,
        );
        getPackageDefinitionStub.callsFake(() => {
          throw new Error();
        });
        untypedClient.logger = new NoopLogger();
        expect(() => client.loadProto()).to.throws(
          InvalidProtoDefinitionException,
        );
        getPackageDefinitionStub.restore();
      });
    });
  });
  describe('close', () => {
    it('should call "close" method', () => {
      const grpcClient = { close: sinon.spy() };
      untypedClient.clients.set('test', grpcClient);
      untypedClient.grpcClients[0] = {};

      client.close();
      expect(grpcClient.close.called).to.be.true;
      expect(untypedClient.clients.size).to.be.eq(0);
      expect(untypedClient.grpcClients.length).to.be.eq(0);
    });
  });

  describe('publish', () => {
    it('should throw exception', () => {
      expect(() => client['publish'](null, null!)).to.throws(Error);
    });
  });

  describe('send', () => {
    it('should throw exception', () => {
      expect(() => client.send(null, null)).to.throws(Error);
    });
  });

  describe('connect', () => {
    it('should throw exception', () => {
      client.connect().catch(error => expect(error).to.be.instanceof(Error));
    });
  });

  describe('dispatchEvent', () => {
    it('should throw exception', () => {
      client['dispatchEvent'](null).catch(error =>
        expect(error).to.be.instanceof(Error),
      );
    });
  });

  describe('lookupPackage', () => {
    it('should return root package in case package name is not defined', () => {
      const root = {};

      expect(client.lookupPackage(root, undefined!)).to.be.equal(root);
      expect(client.lookupPackage(root, '')).to.be.equal(root);
    });
  });
});
