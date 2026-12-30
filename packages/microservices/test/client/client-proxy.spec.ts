import { AsyncLocalStorage } from 'async_hooks';
import { firstValueFrom, lastValueFrom, Observable } from 'rxjs';
import { Logger } from '@nestjs/common';
import { ClientProxy } from '../../client/client-proxy.js';
import { ReadPacket, WritePacket } from '../../interfaces/index.js';

class TestClientProxy extends ClientProxy {
  protected async dispatchEvent<T = any>(
    packet: ReadPacket<any>,
  ): Promise<any> {}

  public async connect() {
    return Promise.resolve();
  }

  public unwrap<T>(): T {
    throw new Error('Method not implemented.');
  }

  public publish(pattern, callback): any {}
  public async close() {}
}

describe('ClientProxy', function () {
  let client: TestClientProxy;
  beforeEach(() => {
    client = new TestClientProxy();
  });

  describe('createObserver', () => {
    describe('returned function calls', () => {
      it(`"error" when first parameter is not null or undefined`, () => {
        const testClient = new TestClientProxy();
        const err = 'test';
        const error = vi.fn();
        const next = vi.fn();
        const complete = vi.fn();
        const observer = {
          error,
          next,
          complete,
        };
        const fn = testClient['createObserver'](observer);

        fn({ err });
        expect(error).toHaveBeenCalledWith(err);
      });

      it(`"next" when first parameter is null or undefined`, () => {
        const testClient = new TestClientProxy();
        const data = 'test';
        const error = vi.fn();
        const next = vi.fn();
        const complete = vi.fn();
        const observer = {
          error,
          next,
          complete,
        };
        const fn = testClient['createObserver'](observer);

        fn({ response: data });
        expect(next).toHaveBeenCalledWith(data);
      });

      it(`"complete" when third parameter is true`, () => {
        const testClient = new TestClientProxy();
        const data = 'test';
        const error = vi.fn();
        const next = vi.fn();
        const complete = vi.fn();
        const observer = {
          error,
          next,
          complete,
        };
        const fn = testClient['createObserver'](observer);

        fn({ data, isDisposed: true } as any);
        expect(complete).toHaveBeenCalled();
      });
    });
  });

  describe('send', () => {
    it(`should return an observable stream`, () => {
      const stream$ = client.send({}, '');
      expect(stream$ instanceof Observable).toBe(true);
    });
    it('should call "connect" on subscribe', () => {
      const connectSpy = vi.spyOn(client, 'connect');
      const stream$ = client.send({ test: 3 }, 'test');

      stream$.subscribe();
      expect(connectSpy).toHaveBeenCalledOnce();
    });
    describe('when "connect" throws', () => {
      it('should return Observable with error', () => {
        vi.spyOn(client, 'connect').mockImplementation(() => {
          throw new Error();
        });
        const stream$ = client.send({ test: 3 }, 'test');
        stream$.subscribe({
          next: () => {},
          error: err => {
            expect(err).toBeInstanceOf(Error);
          },
        });
      });
    });
    describe('when is connected', () => {
      beforeEach(() => {
        vi.spyOn(client, 'connect').mockImplementation(() => Promise.resolve());
      });
      it(`should call "publish"`, () => {
        const pattern = { test: 3 };
        const data = 'test';
        const publishSpy = vi.fn();
        const stream$ = client.send(pattern, data);
        client.publish = publishSpy;

        stream$.subscribe(() => {
          expect(publishSpy).toHaveBeenCalledOnce();
        });
      });
    });
    it('should return Observable with error', () => {
      const err$ = client.send(null, null);
      expect(err$).toBeInstanceOf(Observable);
    });
    describe('when the reply arrives in another async context', () => {
      const storage = new AsyncLocalStorage<string>();
      let reply: (packet: WritePacket) => void;
      let stores: (string | undefined)[];

      const sendAs = async (store: string) => {
        const record = () => stores.push(storage.getStore());
        storage.run(store, () =>
          client
            .send('pattern', 'data')
            .subscribe({ next: record, error: record, complete: record }),
        );
        // "publish" runs once the client has connected
        await new Promise(resolve => setImmediate(resolve));
      };

      beforeEach(() => {
        stores = [];
        client.publish = (_packet, callback) => {
          reply = callback;
          return () => {};
        };
      });

      it('should pass the response to the subscriber in its own context', async () => {
        await sendAs('subscriber');
        storage.run('connection', () =>
          reply({ response: 'response', isDisposed: true }),
        );
        expect(stores).toEqual(['subscriber', 'subscriber']);
      });

      it('should pass the error to the subscriber in its own context', async () => {
        await sendAs('subscriber');
        storage.run('connection', () => reply({ err: 'error' }));
        expect(stores).toEqual(['subscriber']);
      });
    });
  });

  describe('setOnDispatchHook', () => {
    const metadata = { traceId: 'trace-1' };

    it('should let the hook attach metadata to an outgoing request', () => {
      const publishSpy = vi.spyOn(client, 'publish');
      client.setOnDispatchHook(packet => {
        packet.metadata = metadata;
      });

      client.send('pattern', 'data').subscribe();

      return new Promise<void>(resolve =>
        setImmediate(() => {
          expect(publishSpy.mock.calls[0][0]).toEqual({
            pattern: 'pattern',
            data: 'data',
            metadata,
          });
          resolve();
        }),
      );
    });

    it('should let the hook attach metadata to an outgoing event', async () => {
      const dispatchSpy = vi.spyOn(client as any, 'dispatchEvent');
      client.setOnDispatchHook(packet => {
        packet.metadata = metadata;
      });

      await firstValueFrom(client.emit('pattern', 'data'), {
        defaultValue: undefined,
      });

      expect(dispatchSpy).toHaveBeenCalledWith({
        pattern: 'pattern',
        data: 'data',
        metadata,
      });
    });

    it('should send the packet unchanged when no hook is set', async () => {
      const dispatchSpy = vi.spyOn(client as any, 'dispatchEvent');

      await firstValueFrom(client.emit('pattern', 'data'), {
        defaultValue: undefined,
      });

      expect(dispatchSpy).toHaveBeenCalledWith({
        pattern: 'pattern',
        data: 'data',
      });
    });
  });

  describe('emit', () => {
    it(`should return an observable stream`, () => {
      const stream$ = client.emit({}, '');
      expect(stream$ instanceof Observable).toBe(true);
    });
    it('should call "connect" immediately', () => {
      const connectSpy = vi.spyOn(client, 'connect');
      client.emit({ test: 3 }, 'test');
      expect(connectSpy).toHaveBeenCalledOnce();
    });
    describe('when "connect" throws', () => {
      it('should return Observable with error', () => {
        vi.spyOn(client, 'connect').mockImplementation(() => {
          throw new Error();
        });
        const stream$ = client.emit({ test: 3 }, 'test');
        stream$.subscribe({
          next: () => {},
          error: err => {
            expect(err).toBeInstanceOf(Error);
          },
        });
      });
    });
    describe('when is connected', () => {
      beforeEach(() => {
        vi.spyOn(client, 'connect').mockImplementation(() => Promise.resolve());
      });
      it(`should call "dispatchEvent"`, () => {
        const pattern = { test: 3 };
        const data = 'test';
        const dispatchEventSpy = vi
          .fn()
          .mockImplementation(() => Promise.resolve(true));
        const stream$ = client.emit(pattern, data);
        client['dispatchEvent'] = dispatchEventSpy;

        stream$.subscribe(() => {
          expect(dispatchEventSpy).toHaveBeenCalledOnce();
        });
      });
    });
    describe('when the event cannot be sent', () => {
      const error = new Error('broker is down');
      const settle = () => new Promise(resolve => setImmediate(resolve));
      let errorSpy: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        errorSpy = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        vi.spyOn(client, 'connect').mockRejectedValue(error);
      });

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('should log the error of a failed connection when nobody subscribes', async () => {
        client.emit('order.created', { id: 1 });
        await settle();

        expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
          'Failed to send the event "order.created": broker is down',
          error.stack,
        );
      });

      it('should log the error of a failed dispatch when nobody subscribes', async () => {
        vi.spyOn(client, 'connect').mockResolvedValue(undefined);
        vi.spyOn(client as any, 'dispatchEvent').mockRejectedValue(error);

        client.emit({ cmd: 'order' }, { id: 1 });
        await settle();

        expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
          'Failed to send the event "{"cmd":"order"}": broker is down',
          error.stack,
        );
      });

      it('should pass the error to a subscriber instead of logging it', async () => {
        const onError = vi.fn();

        client.emit('order.created', {}).subscribe({ error: onError });
        await settle();

        expect(onError).toHaveBeenCalledExactlyOnceWith(error);
        expect(errorSpy).not.toHaveBeenCalled();
      });

      it('should not log the error when the event is awaited', async () => {
        await expect(
          lastValueFrom(client.emit('order.created', {})),
        ).rejects.toBe(error);

        expect(errorSpy).not.toHaveBeenCalled();
      });

      it('should log the error when the subscriber left before the failure', async () => {
        client.emit('order.created', {}).subscribe().unsubscribe();
        await settle();

        expect(errorSpy).toHaveBeenCalledOnce();
      });

      it('should still pass the error to a subscriber that comes after the failure', async () => {
        const event$ = client.emit('order.created', {});
        await settle();

        await expect(lastValueFrom(event$)).rejects.toBe(error);
      });

      it('should log each failed event', async () => {
        client.emit('order.created', {});
        client.emit('order.paid', {});
        await settle();

        expect(errorSpy.mock.calls.map(([message]) => message)).toEqual([
          'Failed to send the event "order.created": broker is down',
          'Failed to send the event "order.paid": broker is down',
        ]);
      });

      it('should not log the broker url of a failed rmq connection', async () => {
        vi.spyOn(client, 'connect').mockRejectedValue({
          err: error,
          url: 'amqp://user:password@localhost',
        });

        client.emit('order.created', {});
        await settle();

        expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
          'Failed to send the event "order.created": broker is down',
          error.stack,
        );
      });

      it.each([
        [
          'an error without a message',
          Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }),
          'ECONNREFUSED',
        ],
        ['a string', 'Connection lost', 'Connection lost'],
        ['nothing', undefined, 'undefined'],
      ])('should log the reason when %s is thrown', async (_, err, reason) => {
        vi.spyOn(client, 'connect').mockRejectedValue(err);

        client.emit('order.created', {});
        await settle();

        expect(errorSpy.mock.calls[0][0]).toBe(
          `Failed to send the event "order.created": ${reason}`,
        );
      });
    });
    it('should not log anything when the event is sent', async () => {
      const errorSpy = vi.spyOn(Logger.prototype, 'error');

      client.emit('order.created', {});
      await new Promise(resolve => setImmediate(resolve));

      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });
    it('should return Observable with error', () => {
      const err$ = client.emit(null, null);
      expect(err$).toBeInstanceOf(Observable);
    });
  });

  describe('createObserver', () => {
    it('should call next then complete when response is defined and isDisposed is true', () => {
      const next = vi.fn();
      const complete = vi.fn();
      const error = vi.fn();
      const fn = client['createObserver']({ next, complete, error } as any);
      fn({ response: 'data', isDisposed: true });
      expect(next).toHaveBeenCalledWith('data');
      expect(complete).toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    it('should call only complete when response is undefined and isDisposed is true', () => {
      const next = vi.fn();
      const complete = vi.fn();
      const error = vi.fn();
      const fn = client['createObserver']({ next, complete, error } as any);
      fn({ isDisposed: true });
      expect(next).not.toHaveBeenCalled();
      expect(complete).toHaveBeenCalled();
    });
  });

  describe('serializeError', () => {
    it('should return error as-is (identity)', () => {
      const err = new Error('test');
      expect(client['serializeError'](err)).toBe(err);
    });
  });

  describe('serializeResponse', () => {
    it('should return response as-is (identity)', () => {
      const response = { data: 42 };
      expect(client['serializeResponse'](response)).toBe(response);
    });
  });

  describe('assignPacketId', () => {
    it('should add an id property to the packet', () => {
      const packet = { pattern: 'test', data: {} };
      const result = client['assignPacketId'](packet);
      expect(result.id).toBeDefined();
      expect(typeof result.id).toBe('string');
      expect(result.pattern).toBe('test');
    });

    it('should not derive an id from the ids before it', () => {
      // A reply is matched by its id alone, so a peer that answers one request
      // must not be able to guess the ids of the others
      const [first, second, third] = Array.from(
        { length: 3 },
        () => client['assignPacketId']({ pattern: 'test', data: {} }).id,
      );

      expect(second.startsWith(first.slice(1))).toBe(false);
      expect(third.startsWith(second.slice(1))).toBe(false);
    });
  });

  describe('normalizePattern', () => {
    it('should transform object pattern to route string', () => {
      const result = client['normalizePattern']({ cmd: 'test' });
      expect(typeof result).toBe('string');
      expect(result).toContain('test');
    });

    it('should pass string pattern through', () => {
      expect(client['normalizePattern']('my-pattern')).toBe('my-pattern');
    });
  });

  describe('initializeSerializer', () => {
    it('should use IdentitySerializer when no serializer option', () => {
      client['initializeSerializer']({} as any);
      expect(client['serializer']).toBeDefined();
    });

    it('should use IdentitySerializer when options is undefined', () => {
      client['initializeSerializer'](undefined as any);
      expect(client['serializer']).toBeDefined();
    });

    it('should use provided serializer from options', () => {
      const customSerializer = { serialize: vi.fn() };
      client['initializeSerializer']({ serializer: customSerializer } as any);
      expect(client['serializer']).toBe(customSerializer);
    });
  });

  describe('initializeDeserializer', () => {
    it('should use IncomingResponseDeserializer when no deserializer option', () => {
      client['initializeDeserializer']({} as any);
      expect(client['deserializer']).toBeDefined();
    });

    it('should use IncomingResponseDeserializer when options is undefined', () => {
      client['initializeDeserializer'](undefined as any);
      expect(client['deserializer']).toBeDefined();
    });

    it('should use provided deserializer from options', () => {
      const customDeserializer = { deserialize: vi.fn() };
      client['initializeDeserializer']({
        deserializer: customDeserializer,
      } as any);
      expect(client['deserializer']).toBe(customDeserializer);
    });
  });

  describe('getOptionsProp', () => {
    it('should return value when prop exists', () => {
      const options = { host: 'localhost', port: 3000 };
      expect(client['getOptionsProp'](options as any, 'host' as any)).toBe(
        'localhost',
      );
    });

    it('should return defaultValue when prop does not exist', () => {
      const options = {} as any;
      expect(
        client['getOptionsProp'](options, 'host' as any, 'default-host'),
      ).toBe('default-host');
    });

    it('should return undefined defaultValue when obj is falsy', () => {
      expect(
        client['getOptionsProp'](undefined as any, 'host' as any, 'fallback'),
      ).toBe('fallback');
    });

    it('should return defaultValue when prop is set to undefined', () => {
      const options = { host: undefined } as any;
      expect(
        client['getOptionsProp'](options, 'host' as any, 'default-host'),
      ).toBe('default-host');
    });

    it('should return a falsy value other than undefined', () => {
      for (const value of [null, 0, '', false]) {
        const options = { host: value } as any;
        expect(
          client['getOptionsProp'](options, 'host' as any, 'default-host'),
        ).toBe(value);
      }
    });
  });

  describe('status', () => {
    it('should return an observable', () => {
      expect(client.status).toBeDefined();
      expect(client.status.subscribe).toBeDefined();
    });
  });

  describe('on', () => {
    it('should throw "Method not implemented." error', () => {
      expect(() => client.on('event' as any, (() => {}) as any)).toThrow(
        'Method not implemented.',
      );
    });
  });

  describe('routingMap', () => {
    it('should be a Map instance', () => {
      expect(client['routingMap']).toBeInstanceOf(Map);
    });
  });
});
