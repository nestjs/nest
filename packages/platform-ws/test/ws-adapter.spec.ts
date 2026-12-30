import { AsyncLocalStorage } from 'async_hooks';
import { EventEmitter, once } from 'events';
import { createServer } from 'http';
import { type AddressInfo, connect } from 'net';
import type { Duplex } from 'stream';
import {
  config,
  from,
  isObservable,
  lastValueFrom,
  mergeAll,
  of,
  Subject,
  toArray,
  type Observable,
} from 'rxjs';
import { WebSocket, WebSocketServer } from 'ws';
import { WS_PATH_PARAMS } from '../../websockets/constants.js';
import { WsAdapter } from '../adapters/ws-adapter.js';
import { WsProxy } from '../../websockets/context/ws-proxy.js';
import { WsExceptionsHandler } from '../../websockets/exceptions/ws-exceptions-handler.js';
import { WebSocketsController } from '../../websockets/web-sockets-controller.js';

describe('WsAdapter', () => {
  describe('bindMessageHandler', () => {
    const collect = (source: Observable<any>) =>
      lastValueFrom(source.pipe(toArray()));
    const transform = (data: any) => of(data);
    const frame = (payload: unknown) => ({ data: JSON.stringify(payload) });
    const handlersFor = (event: string, callback: (...args: any[]) => any) =>
      new Map([
        [
          event,
          {
            message: event,
            methodName: event,
            callback,
            isAckHandledManually: false,
          },
        ],
      ]) as any;
    const silenceLogger = (adapter: WsAdapter) =>
      vi.spyOn(adapter['logger'], 'error').mockImplementation(() => undefined);

    it('should report a custom message parser that throws', async () => {
      const adapter = new WsAdapter(undefined, {
        messageParser: () => {
          throw new Error('parser blew up');
        },
      });
      const logError = silenceLogger(adapter);

      const result = await collect(
        adapter.bindMessageHandler({ data: 'anything' }, new Map(), transform),
      );

      expect(result).toEqual([]);
      expect(logError).toHaveBeenCalledTimes(1);
    });

    it('should report a throwing parser installed through setMessageParser', async () => {
      const adapter = new WsAdapter();
      adapter.setMessageParser(() => {
        throw new Error('parser blew up');
      });
      const logError = silenceLogger(adapter);

      const result = await collect(
        adapter.bindMessageHandler({ data: 'anything' }, new Map(), transform),
      );

      expect(result).toEqual([]);
      expect(logError).toHaveBeenCalledTimes(1);
    });

    it('should parse a binary JSON message received as an ArrayBuffer', async () => {
      const adapter = new WsAdapter();
      const data = new TextEncoder().encode('{"event":"echo","data":"hello"}');

      const result = await collect(
        adapter.bindMessageHandler(
          { data: data.buffer },
          handlersFor('echo', value => value),
          transform,
        ),
      );

      expect(result).toEqual(['hello']);
    });

    it('should decode a UTF-8 character split across binary fragments', async () => {
      const adapter = new WsAdapter();
      const bytes = Buffer.from('{"event":"echo","data":"café"}');
      const split = bytes.indexOf('é') + 1;

      const result = await collect(
        adapter.bindMessageHandler(
          { data: [bytes.subarray(0, split), bytes.subarray(split)] },
          handlersFor('echo', value => value),
          transform,
        ),
      );

      expect(result).toEqual(['café']);
    });

    it('should stay silent when the default parser rejects a malformed frame', async () => {
      const adapter = new WsAdapter();
      const logError = silenceLogger(adapter);

      const result = await collect(
        adapter.bindMessageHandler({ data: 'not json' }, new Map(), transform),
      );

      expect(result).toEqual([]);
      expect(logError).not.toHaveBeenCalled();
    });

    it('should drop an unregistered event without invoking any handler', async () => {
      const adapter = new WsAdapter();
      const callback = vi.fn();
      const logError = silenceLogger(adapter);

      const result = await collect(
        adapter.bindMessageHandler(
          frame({ event: 'nope', data: {} }),
          handlersFor('known', callback),
          transform,
        ),
      );

      expect(result).toEqual([]);
      expect(callback).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });

    it('should drop the frame when the parser returns nothing', async () => {
      const adapter = new WsAdapter(undefined, {
        messageParser: () => undefined,
      });
      const callback = vi.fn();

      const result = await collect(
        adapter.bindMessageHandler(
          { data: 'anything' },
          handlersFor('known', callback),
          transform,
        ),
      );

      expect(result).toEqual([]);
      expect(callback).not.toHaveBeenCalled();
    });

    it('should invoke the registered handler with the payload and the event name', async () => {
      const adapter = new WsAdapter();
      const callback = vi.fn().mockReturnValue('reply');

      const result = await collect(
        adapter.bindMessageHandler(
          frame({ event: 'known', data: { a: 1 } }),
          handlersFor('known', callback),
          transform,
        ),
      );

      expect(callback).toHaveBeenCalledWith({ a: 1 }, 'known');
      expect(result).toEqual(['reply']);
    });

    it('should not let a throwing handler tear down the message stream', async () => {
      const adapter = new WsAdapter();
      const callback = () => {
        throw new Error('handler blew up');
      };

      const result = await collect(
        adapter.bindMessageHandler(
          frame({ event: 'known', data: {} }),
          handlersFor('known', callback),
          transform,
        ),
      );

      expect(result).toEqual([]);
    });
  });

  describe('bindMessageHandlers', () => {
    const frame = (payload: unknown) => ({ data: JSON.stringify(payload) });
    const bindCountingHandler = (adapter: WsAdapter, client: any) => {
      const counts = { running: 0, maxRunning: 0, handled: [] as number[] };
      adapter.bindMessageHandlers(
        client,
        [
          {
            message: 'test-event',
            methodName: 'handleTestEvent',
            callback: async (data: number) => {
              counts.maxRunning = Math.max(counts.maxRunning, ++counts.running);
              await Promise.resolve();
              counts.running--;
              counts.handled.push(data);
            },
            isAckHandledManually: false,
          },
        ],
        (data: any) => from(data),
      );
      return counts;
    };
    const openClient = () => {
      const client = new EventEmitter() as any;
      client.readyState = 1; // OPEN_STATE
      client.send = vi.fn();
      return client;
    };

    it('should handle at most "maxConcurrentMessages" messages of a client at once', async () => {
      const client = openClient();
      const counts = bindCountingHandler(
        new WsAdapter(undefined, { maxConcurrentMessages: 2 }),
        client,
      );

      for (let i = 0; i < 5; i++) {
        client.emit('message', frame({ event: 'test-event', data: i }));
      }
      expect(counts.running).toBe(2);
      await new Promise(resolve => setTimeout(resolve, 5));

      expect(counts.maxRunning).toBe(2);
      expect(counts.handled).toEqual([0, 1, 2, 3, 4]);
    });

    it('should handle 1000 messages of a client at once by default', () => {
      const client = openClient();
      const counts = bindCountingHandler(new WsAdapter(), client);

      for (let i = 0; i < 1001; i++) {
        client.emit('message', frame({ event: 'test-event', data: i }));
      }

      expect(counts.running).toBe(1000);
    });

    describe('flow control', () => {
      const pausableClient = () => {
        const client = openClient();
        client.bufferedAmount = 0;
        client.pause = vi.fn();
        client.resume = vi.fn();
        client.terminate = vi.fn(() => (client.readyState = 2)); // CLOSING_STATE
        client.sendCallbacks = [] as Array<() => void>;
        client.send = vi.fn((_: string, callback: () => void) =>
          client.sendCallbacks.push(callback),
        );
        return client;
      };
      const bindHandler = (
        adapter: WsAdapter,
        client: any,
        callback: (...args: any[]) => any,
      ) =>
        adapter.bindMessageHandlers(
          client,
          [
            {
              message: 'event',
              methodName: 'event',
              callback,
              isAckHandledManually: false,
            },
          ],
          (data: any) => (isObservable(data) ? data : of(data)),
        );

      it('should stop reading from a client while replies it has not read pile up', () => {
        const client = pausableClient();
        bindHandler(new WsAdapter(), client, () => 'reply');

        // the client reads nothing, so what is sent to it stays queued
        client.bufferedAmount = 2 * 1024 * 1024;
        client.emit('message', frame({ event: 'event' }));
        client.emit('message', frame({ event: 'event' }));
        expect(client.send).toHaveBeenCalledTimes(2);
        expect(client.pause).toHaveBeenCalledTimes(1);

        client.sendCallbacks[0]();
        expect(client.resume).not.toHaveBeenCalled();

        // the replies are out, whatever else may still be queued
        client.sendCallbacks[1]();
        expect(client.resume).toHaveBeenCalledTimes(1);
      });

      it('should resume a client in the async context it was bound in', () => {
        const storage = new AsyncLocalStorage<string>();
        const client = pausableClient();
        client.resume = vi.fn(() => resumedIn.push(storage.getStore()));
        const resumedIn: (string | undefined)[] = [];
        storage.run('client', () =>
          bindHandler(new WsAdapter(), client, () => 'reply'),
        );

        client.bufferedAmount = 2 * 1024 * 1024;
        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).toHaveBeenCalledTimes(1);

        // e.g. the write callback of a reply to another client
        storage.run('another client', () => client.sendCallbacks[0]());
        expect(resumedIn).toEqual(['client']);
      });

      it('should stop reading from a client while what its filters sent piles up', () => {
        const client = pausableClient();
        let pingCallback: (() => void) | undefined;
        client.ping = vi.fn(
          (_data, _mask, callback) => (pingCallback = callback),
        );
        // e.g. an exception filter, which sends to the client itself
        bindHandler(new WsAdapter(), client, () => {
          client.send('error', undefined);
          return undefined;
        });

        client.bufferedAmount = 2 * 1024 * 1024;
        client.emit('message', frame({ event: 'event' }));
        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).toHaveBeenCalledTimes(1);
        expect(client.ping).toHaveBeenCalledTimes(1);

        // what was queued before the ping is out
        client.bufferedAmount = 0;
        pingCallback!();
        expect(client.resume).toHaveBeenCalledTimes(1);
      });

      it('should stop reading from a client while its messages wait for their turn', () => {
        const client = pausableClient();
        const replies: Subject<string>[] = [];
        bindHandler(
          new WsAdapter(undefined, { maxConcurrentMessages: 1 }),
          client,
          () => {
            const reply$ = new Subject<string>();
            replies.push(reply$);
            return reply$;
          },
        );

        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).not.toHaveBeenCalled();
        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).toHaveBeenCalledTimes(1);

        replies[0].complete();
        expect(replies).toHaveLength(2);
        expect(client.resume).toHaveBeenCalledTimes(1);
      });

      it('should not read from a client again while another gateway still holds it back', () => {
        const client = pausableClient();
        const adapter = new WsAdapter(undefined, { maxConcurrentMessages: 1 });
        // gateways that share a server each bind their handlers to the client
        const [slowReplies, fastReplies] = [0, 1].map(() => {
          const replies: Subject<string>[] = [];
          bindHandler(adapter, client, () => {
            const reply$ = new Subject<string>();
            replies.push(reply$);
            return reply$;
          });
          return replies;
        });

        client.emit('message', frame({ event: 'event' }));
        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).toHaveBeenCalledTimes(1);

        // one gateway has caught up, the other still has a message waiting
        fastReplies[0].complete();
        expect(fastReplies).toHaveLength(2);
        expect(slowReplies).toHaveLength(1);
        expect(client.resume).not.toHaveBeenCalled();

        slowReplies[0].complete();
        expect(slowReplies).toHaveLength(2);
        expect(client.resume).toHaveBeenCalledTimes(1);

        // and the client can be held back again afterwards
        client.emit('message', frame({ event: 'event' }));
        expect(client.pause).toHaveBeenCalledTimes(2);
      });

      describe('while it does not read from a client', () => {
        // one message at a time, and its handler never replies or completes
        const bindSilentHandler = (client: any) => {
          const replies: Subject<string>[] = [];
          bindHandler(
            new WsAdapter(undefined, { maxConcurrentMessages: 1 }),
            client,
            () => {
              const reply$ = new Subject<string>();
              replies.push(reply$);
              return reply$;
            },
          );
          return replies;
        };
        const pingableClient = () => {
          const client = pausableClient();
          client.ping = vi.fn();
          return client;
        };

        beforeEach(() => {
          vi.useFakeTimers();
        });
        afterEach(() => {
          vi.useRealTimers();
        });

        it('should ping it every 5 seconds, to find out whether it is still there', () => {
          const client = pingableClient();
          const replies = bindSilentHandler(client);

          client.emit('message', frame({ event: 'event' }));
          vi.advanceTimersByTime(10_000);
          expect(client.ping).not.toHaveBeenCalled();

          client.emit('message', frame({ event: 'event' }));
          expect(client.pause).toHaveBeenCalledTimes(1);
          vi.advanceTimersByTime(10_000);
          expect(client.ping).toHaveBeenCalledTimes(2);

          // reading resumes
          replies[0].complete();
          expect(client.resume).toHaveBeenCalledTimes(1);
          vi.advanceTimersByTime(10_000);
          expect(client.ping).toHaveBeenCalledTimes(2);
          expect(vi.getTimerCount()).toBe(0);
        });

        it('should not ping a client that has data queued for it', () => {
          const client = pingableClient();
          bindSilentHandler(client);
          client.emit('message', frame({ event: 'event' }));
          client.emit('message', frame({ event: 'event' }));

          client.bufferedAmount = 1;
          vi.advanceTimersByTime(5_000);
          expect(client.ping).not.toHaveBeenCalled();

          client.bufferedAmount = 0;
          vi.advanceTimersByTime(5_000);
          expect(client.ping).toHaveBeenCalledTimes(1);
        });

        it('should stop pinging a client that is closing', () => {
          const client = pingableClient();
          bindSilentHandler(client);
          client.emit('message', frame({ event: 'event' }));
          client.emit('message', frame({ event: 'event' }));

          client.readyState = 2; // CLOSING_STATE
          vi.advanceTimersByTime(10_000);
          expect(client.ping).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(0);
        });

        it('should stop pinging a client that has closed', () => {
          const client = pingableClient();
          bindSilentHandler(client);
          client.emit('message', frame({ event: 'event' }));
          client.emit('message', frame({ event: 'event' }));
          expect(vi.getTimerCount()).toBe(1);

          client.emit('close');
          expect(vi.getTimerCount()).toBe(0);
        });
      });

      it('should close a client once more than "maxSendBufferSize" bytes are queued for it', () => {
        const client = pausableClient();
        const adapter = new WsAdapter(undefined, { maxSendBufferSize: 1024 });
        const logWarn = vi
          .spyOn(adapter['logger'], 'warn')
          .mockImplementation(() => undefined);
        client.send = vi.fn(
          (payload: string) => (client.bufferedAmount += payload.length),
        );
        bindHandler(adapter, client, () => 'x'.repeat(1024));

        client.emit('message', frame({ event: 'event' }));

        expect(client.terminate).toHaveBeenCalledTimes(1);
        expect(logWarn).toHaveBeenCalledTimes(1);
      });

      it('should not handle the messages of a client with more than "maxSendBufferSize" bytes queued', () => {
        const client = pausableClient();
        const callback = vi.fn();
        const adapter = new WsAdapter(undefined, { maxSendBufferSize: 1024 });
        vi.spyOn(adapter['logger'], 'warn').mockImplementation(() => undefined);
        bindHandler(adapter, client, callback);

        // e.g. what exception filters sent to a client that reads nothing
        client.bufferedAmount = 1025;
        client.emit('message', frame({ event: 'event' }));

        expect(callback).not.toHaveBeenCalled();
        expect(client.terminate).toHaveBeenCalledTimes(1);
      });

      it('should let 128 MB be queued for a client by default', () => {
        const client = pausableClient();
        const callback = vi.fn();
        const adapter = new WsAdapter();
        vi.spyOn(adapter['logger'], 'warn').mockImplementation(() => undefined);
        bindHandler(adapter, client, callback);

        client.bufferedAmount = 128 * 1024 * 1024;
        client.emit('message', frame({ event: 'event' }));
        expect(client.terminate).not.toHaveBeenCalled();

        client.bufferedAmount++;
        client.emit('message', frame({ event: 'event' }));
        expect(callback).toHaveBeenCalledTimes(1);
        expect(client.terminate).toHaveBeenCalledTimes(1);
      });

      it('should pace a real client that reads its replies slowly', async () => {
        const adapter = new WsAdapter();
        const server = adapter.create(0, { host: '127.0.0.1' });
        const reply = 'x'.repeat(64 * 1024);
        server.on('connection', (client: any) =>
          bindHandler(adapter, client, () => reply),
        );
        await once(server, 'listening');
        const connected = once(server, 'connection');
        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
        try {
          await once(client, 'open');
          const [serverClient] = await connected;
          const pause = vi.spyOn(serverClient, 'pause');
          const resume = vi.spyOn(serverClient, 'resume');

          // 6.4 MB of replies, more than the socket buffers hold
          const count = 100;
          client.pause();
          for (let i = 0; i < count; i++) {
            client.send(JSON.stringify({ event: 'event' }));
          }
          await vi.waitFor(() => expect(pause).toHaveBeenCalled());

          let received = 0;
          client.on('message', () => received++);
          client.resume();
          await vi.waitFor(() => expect(received).toBe(count));
          expect(resume).toHaveBeenCalled();
        } finally {
          client.terminate();
          await adapter.close(server);
          await adapter.dispose();
        }
      });
    });

    it('should not let a rejecting handler tear down the message stream', async () => {
      const unhandled: unknown[] = [];
      config.onUnhandledError = err => unhandled.push(err);

      // an app-level @Catch() filter that rethrows
      const exceptionsHandler = new WsExceptionsHandler();
      exceptionsHandler.setCustomFilters([
        {
          exceptionMetatypes: [],
          func: (exception: any) => {
            throw exception;
          },
        },
      ] as any);

      const adapter = new WsAdapter();
      const logError = vi
        .spyOn(adapter['logger'], 'error')
        .mockImplementation(() => undefined);

      const client = new EventEmitter() as any;
      client.readyState = 1; // OPEN_STATE
      const replies: any[] = [];
      client.send = (payload: string) => replies.push(JSON.parse(payload));

      let calls = 0;
      const callback = new WsProxy()
        .create(
          async () => {
            if (++calls === 1) throw new Error('handler blew up');
            return 'ok';
          },
          exceptionsHandler,
          'known',
        )
        .bind(undefined, client);

      // same transform WebSocketsController.subscribeMessages passes in
      const realTransform = (data: any) =>
        from(
          WebSocketsController.prototype.pickResult.call(undefined, data),
        ).pipe(mergeAll());

      adapter.bindMessageHandlers(
        client,
        [
          {
            message: 'known',
            methodName: 'm',
            callback,
            isAckHandledManually: false,
          },
        ],
        realTransform,
      );

      client.emit('message', frame({ event: 'known', data: {} }));
      await new Promise(resolve => setTimeout(resolve, 5));
      client.emit('message', frame({ event: 'known', data: {} }));
      await new Promise(resolve => setTimeout(resolve, 5));
      config.onUnhandledError = null;

      expect(calls).toBe(2);
      expect(replies).toEqual(['ok']);
      expect(unhandled).toEqual([]);
      expect(logError).toHaveBeenCalledTimes(1);
    });

    describe('with an asynchronous exception filter', () => {
      // same transform WebSocketsController.subscribeMessages passes in
      const realTransform = (data: any) =>
        from(
          WebSocketsController.prototype.pickResult.call(undefined, data),
        ).pipe(mergeAll());
      const bindFailingHandler = (
        adapter: WsAdapter,
        client: any,
        filter: () => Promise<unknown>,
      ) => {
        const exceptionsHandler = new WsExceptionsHandler();
        exceptionsHandler.setCustomFilters([
          { exceptionMetatypes: [], func: filter },
        ] as any);
        const callback = vi.fn(async () => {
          throw new Error('Forbidden');
        });
        adapter.bindMessageHandlers(
          client,
          [
            {
              message: 'known',
              methodName: 'm',
              callback: new WsProxy()
                .create(callback, exceptionsHandler, 'known')
                .bind(undefined, client),
              isAckHandledManually: false,
            },
          ],
          realTransform,
        );
        return callback;
      };
      const tick = () => new Promise(resolve => setTimeout(resolve, 5));

      it('should count a message as handled until its filter is done', async () => {
        const client = openClient();
        const audits: Array<() => void> = [];
        const callback = bindFailingHandler(
          new WsAdapter(undefined, { maxConcurrentMessages: 1 }),
          client,
          () => new Promise<void>(resolve => audits.push(resolve)),
        );

        client.emit('message', frame({ event: 'known' }));
        client.emit('message', frame({ event: 'known' }));
        await tick();
        expect(callback).toHaveBeenCalledTimes(1);

        audits[0]();
        await tick();
        expect(callback).toHaveBeenCalledTimes(2);
      });

      it('should log a filter that rejects', async () => {
        const unhandled: unknown[] = [];
        config.onUnhandledError = err => unhandled.push(err);
        const client = openClient();
        const adapter = new WsAdapter();
        const logError = vi
          .spyOn(adapter['logger'], 'error')
          .mockImplementation(() => undefined);
        const error = new Error('audit log unreachable');
        bindFailingHandler(adapter, client, () => Promise.reject(error));

        client.emit('message', frame({ event: 'known' }));
        await tick();
        config.onUnhandledError = null;

        expect(logError).toHaveBeenCalledWith(error);
        expect(unhandled).toEqual([]);
      });
    });

    it('should not let an unserializable response escape as an uncaught error', async () => {
      const unhandled: unknown[] = [];
      config.onUnhandledError = err => unhandled.push(err);

      const adapter = new WsAdapter();
      const logError = vi
        .spyOn(adapter['logger'], 'error')
        .mockImplementation(() => undefined);

      const client = new EventEmitter() as any;
      client.readyState = 1; // OPEN_STATE
      const replies: any[] = [];
      client.send = (payload: string) => replies.push(JSON.parse(payload));

      adapter.bindMessageHandlers(
        client,
        [
          {
            message: 'echo',
            methodName: 'echo',
            // JSON.stringify throws on a BigInt on every Node.js version. A
            // value nested deeper than it can recurse is not enough: from
            // Node.js 26 on, it serializes values of any depth.
            callback: (data: any) => ({
              event: 'echo',
              data: data === 'unserializable' ? { limit: 10n } : data,
            }),
            isAckHandledManually: false,
          },
        ],
        (data: any) => of(data),
      );

      client.emit('message', frame({ event: 'echo', data: 'unserializable' }));
      client.emit('message', frame({ event: 'echo', data: 'ok' }));
      await new Promise(resolve => setTimeout(resolve, 5));
      config.onUnhandledError = null;

      expect(unhandled).toEqual([]);
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toBeInstanceOf(TypeError);
      expect(replies).toEqual([{ event: 'echo', data: 'ok' }]);
    });

    it('should not handle messages from a client the server has started closing', () => {
      const adapter = new WsAdapter();
      const client = new EventEmitter() as any;
      client.readyState = 1; // OPEN_STATE
      client.send = vi.fn();
      const callback = vi.fn().mockReturnValue('reply');

      adapter.bindMessageHandlers(
        client,
        [
          {
            message: 'push',
            methodName: 'push',
            callback,
            isAckHandledManually: false,
          },
        ],
        (data: any) => of(data),
      );

      client.emit('message', frame({ event: 'push', data: 1 }));
      // e.g. handleConnection() called client.close(): ws still emits what
      // the client sent before it received the close frame
      client.readyState = 2; // CLOSING_STATE
      client.emit('message', frame({ event: 'push', data: 2 }));

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(1, 'push');
      expect(client.send).toHaveBeenCalledTimes(1);
    });

    it('should not handle the waiting messages of a client that a handler has closed', async () => {
      const client = openClient();
      client.pause = vi.fn();
      client.resume = vi.fn();
      client.close = vi.fn(() => (client.readyState = 2)); // CLOSING_STATE
      const handled: number[] = [];
      const adapter = new WsAdapter(undefined, { maxConcurrentMessages: 1 });

      adapter.bindMessageHandlers(
        client,
        [
          {
            message: 'guess',
            methodName: 'guess',
            callback: async (data: number) => {
              await Promise.resolve();
              handled.push(data);
              if (handled.length === 3) {
                client.close();
              }
            },
            isAckHandledManually: false,
          },
        ],
        (data: any) => from(data),
      );

      // a single read: every message is emitted before a handler settles
      for (let i = 0; i < 10; i++) {
        client.emit('message', frame({ event: 'guess', data: i }));
      }
      await new Promise(resolve => setTimeout(resolve, 5));

      expect(handled).toEqual([0, 1, 2]);
      // or the client's answer to the close frame would never be read
      expect(client.resume).toHaveBeenCalledTimes(1);
    });
  });

  describe('dispose', () => {
    it('should remove the upgrade listener it added to a caller-supplied server', async () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer);

      adapter.create(0, { path: '/live' });
      expect(httpServer.listenerCount('upgrade')).toBe(1);

      await adapter.dispose();

      expect(httpServer.listenerCount('upgrade')).toBe(0);
    });

    it('should not accumulate upgrade listeners across adapters sharing a server', async () => {
      const httpServer = createServer();

      for (let i = 0; i < 3; i++) {
        const adapter = new WsAdapter(httpServer);
        adapter.create(0, { path: '/live' });
        await adapter.dispose();
      }

      expect(httpServer.listenerCount('upgrade')).toBe(0);
    });
  });

  describe('path matching', () => {
    let adapter: WsAdapter;
    let httpServer: ReturnType<typeof createServer>;
    let port: number;
    const sockets: WebSocket[] = [];

    beforeEach(async () => {
      httpServer = createServer();
      adapter = new WsAdapter(httpServer);
      vi.spyOn(adapter['logger'], 'error').mockImplementation(() => undefined);
      await new Promise<void>(resolve => httpServer.listen(0, () => resolve()));
      port = (httpServer.address() as AddressInfo).port;
    });

    afterEach(async () => {
      for (const socket of sockets.splice(0)) {
        socket.terminate();
      }
      await adapter.dispose();
      await new Promise<void>((resolve, reject) =>
        httpServer.close(err => (err ? reject(err) : resolve())),
      );
    });

    function connect(pathname: string) {
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`);
        sockets.push(ws);
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
      });
    }

    function expectReject(pathname: string, statusCode?: number) {
      return new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`);
        sockets.push(ws);
        ws.once('open', () =>
          reject(new Error(`Should not connect to ${pathname}`)),
        );
        ws.once('error', () => resolve());
        ws.once('unexpected-response', (_request, response) =>
          statusCode === undefined || response.statusCode === statusCode
            ? resolve()
            : reject(
                new Error(
                  `Expected ${pathname} to be answered with ${statusCode}, got ${response.statusCode}`,
                ),
              ),
        );
        ws.once('close', () => resolve());
      });
    }

    it('should throw when compiling an invalid path-to-regexp v8 pattern', () => {
      expect(() => adapter.create(0, { path: '/legacy/*' })).toThrow(
        /named wildcards/,
      );
    });

    it('should route overlapping dynamic paths by registration order', async () => {
      const specific = adapter.create(0, { path: '/files/:id/meta' });
      adapter.create(0, { path: '/files/*path' });

      const winner = new Promise<string>(resolve => {
        specific.once('connection', (client: any) => {
          expect(client[WS_PATH_PARAMS]).toEqual({ id: '1' });
          expect(client.upgradeReq).toBeUndefined();
          resolve('specific');
        });
      });

      await connect('/files/1/meta');
      await expect(winner).resolves.toBe('specific');
    });

    it('should expose handshake params on the request and WS_PATH_PARAMS', async () => {
      const server = adapter.create(0, { path: '/chat/:roomId/socket' });
      const seen = new Promise<{ params: unknown; requestParams: unknown }>(
        resolve => {
          server.once('connection', (client: any, req: any) => {
            resolve({
              params: client[WS_PATH_PARAMS],
              requestParams: req.params,
            });
          });
        },
      );

      await connect('/chat/room-1/socket');
      await expect(seen).resolves.toEqual({
        params: { roomId: 'room-1' },
        requestParams: { roomId: 'room-1' },
      });
    });

    it('should return wildcard captures as arrays, matching HTTP @Param()', async () => {
      const server = adapter.create(0, { path: '/files/*path' });
      const seen = new Promise<unknown>(resolve => {
        server.once('connection', (client: any) => {
          resolve(client[WS_PATH_PARAMS]);
        });
      });

      await connect('/files/a/b/c');
      await expect(seen).resolves.toEqual({ path: ['a', 'b', 'c'] });
    });

    it('should match optional brace groups', async () => {
      const server = adapter.create(0, { path: '/chat{/lobby}' });
      const connections: string[] = [];
      server.on('connection', (_client: unknown, req: { url?: string }) => {
        connections.push(req.url!);
      });

      await connect('/chat');
      await connect('/chat/lobby');
      expect(connections).toEqual(['/chat', '/chat/lobby']);
    });

    it('should not match a trailing slash or a different case', async () => {
      adapter.create(0, { path: '/chat/:roomId/socket' });

      await expectReject('/chat/room-1/socket/');
      await expectReject('/CHAT/room-1/socket');
    });

    it('should reject malformed percent-encoding with a 500, without telling the client what failed', async () => {
      adapter.create(0, { path: '/chat/:roomId/socket' });
      // The path is decoded while it is matched, which throws on what the
      // client sent. Like any other failure of an upgrade, that is for the
      // logs, so the client is only told that the handshake failed.
      await expectReject('/chat/%E0%A4%A/socket', 500);
    });

    it('should match a dynamic path on a separate HTTP port', async () => {
      const extraPort = await new Promise<number>((resolve, reject) => {
        const probe = createServer();
        probe.once('error', reject);
        probe.listen(0, () => {
          const { port } = probe.address() as AddressInfo;
          probe.close(err => (err ? reject(err) : resolve(port)));
        });
      });

      const server = adapter.create(extraPort, { path: '/dyn/:id' });
      const extraHttp = adapter['httpServersRegistry'].get(extraPort);
      if (extraHttp && !extraHttp.listening) {
        await new Promise<void>((resolve, reject) => {
          extraHttp.once('listening', () => resolve());
          extraHttp.once('error', reject);
        });
      }

      const seen = new Promise<unknown>(resolve => {
        server.once('connection', (client: any) => {
          resolve(client[WS_PATH_PARAMS]);
        });
      });

      const ws = new WebSocket(`ws://127.0.0.1:${extraPort}/dyn/xyz`);
      sockets.push(ws);
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      await expect(seen).resolves.toEqual({ id: 'xyz' });
    });
  });

  describe('upgrade listener', () => {
    it('should close the socket of an upgrade request whose URL cannot be parsed', async () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer);
      adapter.create(0, { path: '/live' });
      const upgraded = new Promise<Duplex>(resolve =>
        httpServer.once('upgrade', (_, socket) => resolve(socket)),
      );
      await new Promise<void>(resolve =>
        httpServer.listen(0, '127.0.0.1', resolve),
      );
      const { port } = httpServer.address() as AddressInfo;

      // half-open, so that closing the connection is left to the server
      const client = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
      try {
        client.write(
          'GET /live HTTP/1.1\r\nHost: a b\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
        );
        const [reply] = await once(client, 'data');
        const socket = await upgraded;

        expect(reply.toString()).toBe(
          'HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        );
        // what a client resetting the connection would raise
        expect(() =>
          socket.emit('error', new Error('read ECONNRESET')),
        ).not.toThrow();
        if (!socket.destroyed) {
          await once(socket, 'close');
        }
      } finally {
        client.destroy();
        await adapter.dispose();
        await new Promise(resolve => httpServer.close(resolve));
      }
    });

    it('should leave an upgrade request for another path to the other upgrade listeners', async () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer);
      adapter.create(0, { path: '/live' });
      // e.g. GraphQL subscriptions served by "graphql-ws" on the same server
      const otherServer = new WebSocketServer({ noServer: true });
      httpServer.on('upgrade', (request, socket, head) => {
        if (request.url === '/graphql') {
          otherServer.handleUpgrade(request, socket, head, ws =>
            otherServer.emit('connection', ws, request),
          );
        }
      });
      await new Promise<void>(resolve =>
        httpServer.listen(0, '127.0.0.1', resolve),
      );
      const { port } = httpServer.address() as AddressInfo;

      const client = new WebSocket(`ws://127.0.0.1:${port}/graphql`);
      try {
        await expect(
          Promise.race([
            once(client, 'open'),
            once(client, 'error').then(([err]) => Promise.reject(err)),
          ]),
        ).resolves.toBeDefined();
      } finally {
        client.terminate();
        otherServer.clients.forEach(ws => ws.terminate());
        await adapter.dispose();
        await new Promise(resolve => httpServer.close(resolve));
      }
    });

    it.each([
      ['/live/', '/live/'],
      ['/live', '/live/'],
      ['/live/', '/live'],
    ])(
      'should match the gateway path %s with the client path %s',
      async (gatewayPath, clientPath) => {
        const httpServer = createServer();
        const adapter = new WsAdapter(httpServer);
        adapter.create(0, { path: gatewayPath });
        await new Promise<void>(resolve =>
          httpServer.listen(0, '127.0.0.1', resolve),
        );
        const { port } = httpServer.address() as AddressInfo;

        const client = new WebSocket(`ws://127.0.0.1:${port}${clientPath}`);
        try {
          const opened = new Promise<'open'>((resolve, reject) => {
            client.once('open', () => resolve('open'));
            client.once('error', reject);
          });

          await expect(opened).resolves.toBe('open');
        } finally {
          client.terminate();
          await adapter.dispose();
          await new Promise(resolve => httpServer.close(resolve));
        }
      },
    );

    it('should refuse a path with a long run of slashes without blocking', () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer);
      adapter.create(0, { path: '/live' });
      const socket = { on: vi.fn(), destroy: vi.fn() };
      const request = {
        url: `/live${'/'.repeat(100_000)}x`,
        headers: { host: 'localhost' },
      };
      const startedAt = performance.now();
      httpServer.emit('upgrade', request, socket, Buffer.alloc(0));
      expect(performance.now() - startedAt).toBeLessThan(1000);
      expect(socket.destroy).toHaveBeenCalledOnce();
    });

    it('should close the socket of an upgrade request for another path when no other listener can claim it', async () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer);
      adapter.create(0, { path: '/live' });
      await new Promise<void>(resolve =>
        httpServer.listen(0, '127.0.0.1', resolve),
      );
      const { port } = httpServer.address() as AddressInfo;

      const client = new WebSocket(`ws://127.0.0.1:${port}/unknown`);
      const closed = new Promise(resolve => client.on('close', resolve));
      const failed = new Promise(resolve => client.on('error', resolve));
      try {
        expect(await failed).toMatchObject({ code: 'ECONNRESET' });
        await closed;
      } finally {
        await adapter.dispose();
        await new Promise(resolve => httpServer.close(resolve));
      }
    });

    describe('when another upgrade listener is present', () => {
      // bytesWritten is what the connection has already been sent, for example
      // the responses to earlier requests on a keep-alive connection
      const upgrade = (
        bytesWritten: number,
        options?: { unclaimedUpgradeTimeout?: number },
      ) => {
        const httpServer = createServer();
        const adapter = new WsAdapter(httpServer, options);
        adapter.create(0, { path: '/live' });
        // e.g. GraphQL subscriptions, which serve only their own path
        httpServer.on('upgrade', () => undefined);
        const socket = Object.assign(new EventEmitter(), {
          writable: true,
          bytesWritten,
          destroy: vi.fn(),
        });
        const request = { url: '/unknown', headers: { host: 'localhost' } };
        httpServer.emit('upgrade', request, socket, Buffer.alloc(0));
        return { adapter, socket };
      };

      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('should close the socket of an upgrade request that no listener claims after a delay', async () => {
        const { adapter, socket } = upgrade(0);

        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(socket.destroy).toHaveBeenCalledOnce();

        await adapter.dispose();
      });

      it('should wait for "unclaimedUpgradeTimeout" before closing an unclaimed socket', async () => {
        const { adapter, socket } = upgrade(0, {
          unclaimedUpgradeTimeout: 5000,
        });

        vi.advanceTimersByTime(4999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();

        await adapter.dispose();
      });

      it('should leave an unclaimed socket open when "unclaimedUpgradeTimeout" is 0', async () => {
        const { adapter, socket } = upgrade(0, { unclaimedUpgradeTimeout: 0 });

        vi.runAllTimers();
        expect(socket.destroy).not.toHaveBeenCalled();

        await adapter.dispose();
      });

      it('should keep the socket of an upgrade request that another listener answered', async () => {
        const { adapter, socket } = upgrade(0);
        // the other listener's handshake response, and its reader
        socket.bytesWritten += 129;
        socket.on('data', () => undefined);

        vi.advanceTimersByTime(1000);
        expect(socket.destroy).not.toHaveBeenCalled();

        await adapter.dispose();
      });

      it('should close a socket written to after the upgrade that nobody reads', async () => {
        const { adapter, socket } = upgrade(0);
        // a route's late response to a request sent in the same read
        socket.bytesWritten += 124;

        vi.advanceTimersByTime(1000);
        expect(socket.destroy).toHaveBeenCalledOnce();

        await adapter.dispose();
      });

      it('should close an unclaimed socket that arrives with bytes already written', async () => {
        // a keep-alive connection that answered a plain request first
        const { adapter, socket } = upgrade(124);

        vi.advanceTimersByTime(1000);
        expect(socket.destroy).toHaveBeenCalledOnce();

        await adapter.dispose();
      });

      it('should keep an answered socket that arrives with bytes already written', async () => {
        const { adapter, socket } = upgrade(124);
        socket.bytesWritten += 129;
        socket.on('data', () => undefined);

        vi.advanceTimersByTime(1000);
        expect(socket.destroy).not.toHaveBeenCalled();

        await adapter.dispose();
      });
    });
  });

  describe('upgrade hooks', () => {
    // How the handshake of a client ended: 'open', or the status it got, or
    // 'closed' when the server cut the connection
    const connect = (url: string, protocols?: string[]) =>
      new Promise<'open' | 'closed' | number>(resolve => {
        const client = new WebSocket(url, protocols);
        client.once('open', () => {
          resolve('open');
          client.terminate();
        });
        client.once('unexpected-response', (_, response) => {
          resolve(response.statusCode!);
          response.resume();
          client.terminate();
        });
        client.once('error', () => resolve('closed'));
      });
    let adapter: WsAdapter;
    let logError: ReturnType<typeof vi.spyOn>;
    let cleanUp: Array<() => Promise<unknown>>;

    beforeEach(() => {
      adapter = new WsAdapter();
      logError = vi
        .spyOn(adapter['logger'], 'error')
        .mockImplementation(() => undefined);
      cleanUp = [];
    });
    afterEach(async () => {
      for (const step of cleanUp.reverse()) {
        await step();
      }
      await adapter.dispose();
    });

    // A port of its own, where ws creates the HTTP server and listens for
    // upgrades itself, or the HTTP server of the application
    const layouts = {
      'on a port of its own': async (options: Record<string, any>) => {
        const server = adapter.create(0, { ...options, host: '127.0.0.1' });
        cleanUp.push(() => adapter.close(server));
        await once(server, 'listening');
        return { server, url: `ws://127.0.0.1:${server.address().port}` };
      },
      'on the HTTP server': async (options: Record<string, any>) => {
        const httpServer = createServer();
        adapter = new WsAdapter(httpServer);
        vi.spyOn(adapter['logger'], 'error').mockImplementation(logError);
        const server = adapter.create(0, { ...options, path: '/live' });
        await new Promise<void>(resolve =>
          httpServer.listen(0, '127.0.0.1', resolve),
        );
        cleanUp.push(
          () => adapter.close(server),
          () => new Promise(resolve => httpServer.close(resolve)),
        );
        const { port } = httpServer.address() as AddressInfo;
        return { server, url: `ws://127.0.0.1:${port}/live` };
      },
    };

    describe.each(Object.entries(layouts))('%s', (_, listen) => {
      it('should refuse a client with 500 when "verifyClient" throws', async () => {
        const error = new Error('token of another length');
        const { url } = await listen({
          verifyClient: () => {
            throw error;
          },
        });

        expect(await connect(url)).toBe(500);
        expect(logError).toHaveBeenCalledWith(error);
      });

      it('should refuse a client with 500 when the promise of "verifyClient" rejects', async () => {
        const error = new Error('token store unreachable');
        const { url } = await listen({
          verifyClient: (_: unknown, _callback: () => void) =>
            Promise.reject(error),
        });

        expect(await connect(url)).toBe(500);
        expect(logError).toHaveBeenCalledWith(error);
      });

      it('should wait for the promise of a "verifyClient" without a callback', async () => {
        const verdicts = [false, true];
        const { url } = await listen({
          verifyClient: async () => verdicts.shift(),
        });

        expect(await connect(url)).toBe(401);
        expect(await connect(url)).toBe('open');
      });

      it('should still accept a client "verifyClient" calls back for', async () => {
        const { url } = await listen({
          verifyClient: (_: unknown, callback: (verified: boolean) => void) =>
            setImmediate(() => callback(true)),
        });

        expect(await connect(url)).toBe('open');
      });

      it('should cut off a client, and not hand it to the gateway, when "handleProtocols" throws', async () => {
        const error = new Error('unknown protocol');
        const { server, url } = await listen({
          handleProtocols: () => {
            throw error;
          },
        });
        const onConnection = vi.fn();
        adapter.bindClientConnect(server, onConnection);

        expect(await connect(url, ['chat'])).toBe('closed');
        expect(logError).toHaveBeenCalledWith(error);
        expect(onConnection).not.toHaveBeenCalled();
      });

      it('should still hand a client to the gateway when "handleProtocols" picks a protocol', async () => {
        const { server, url } = await listen({
          handleProtocols: (protocols: Set<string>) =>
            protocols.values().next().value,
        });
        const onConnection = vi.fn();
        adapter.bindClientConnect(server, onConnection);

        expect(await connect(url, ['chat'])).toBe('open');
        expect(onConnection).toHaveBeenCalledTimes(1);
      });
    });

    describe('on the HTTP server', () => {
      it('should answer 500 without telling the client what failed', async () => {
        const { server, url } = await layouts['on the HTTP server']({});
        const error = new Error('internal detail');
        server.on('headers', () => {
          throw error;
        });

        expect(await connect(url)).toBe(500);
        expect(logError).toHaveBeenCalledWith(error);
      });

      it('should close a client whose connection failed to be handled', async () => {
        const { server, url } = await layouts['on the HTTP server']({});
        const error = new Error('connection hook blew up');
        server.on('connection', () => {
          throw error;
        });

        const client = new WebSocket(url);
        const [code] = await once(client, 'close');
        expect(code).toBe(1006);
        expect(logError).toHaveBeenCalledWith(error);
      });
    });
  });

  describe('create (own port and path)', () => {
    const getFreePort = async () => {
      const probe = createServer();
      await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
      const { port } = probe.address() as AddressInfo;
      await new Promise(resolve => probe.close(resolve));
      return port;
    };
    let adapter: WsAdapter;
    let port: number;

    beforeEach(async () => {
      adapter = new WsAdapter();
      port = await getFreePort();
    });
    afterEach(() => adapter.dispose());

    it('should answer a request that is not an upgrade with 426', async () => {
      adapter.create(port, { path: '/chat', host: '127.0.0.1' });
      const httpServer = adapter['httpServersRegistry'].get(port);
      if (!httpServer.listening) {
        await once(httpServer, 'listening');
      }

      const response = await fetch(`http://127.0.0.1:${port}/chat`, {
        signal: AbortSignal.timeout(1000),
      });

      expect(response.status).toBe(426);
      expect(await response.text()).toBe('Upgrade Required');
    });

    describe('when gateways share the port', () => {
      let logError: ReturnType<typeof vi.spyOn>;
      let logWarn: ReturnType<typeof vi.spyOn>;
      beforeEach(() => {
        logError = vi
          .spyOn(adapter['logger'], 'error')
          .mockImplementation(() => undefined);
        logWarn = vi
          .spyOn(adapter['logger'], 'warn')
          .mockImplementation(() => undefined);
      });

      it('should refuse a gateway that sets another host than the port listens on', () => {
        adapter.create(port, { path: '/a', host: '127.0.0.1' });

        expect(() =>
          adapter.create(port, { path: '/b', host: '0.0.0.0' }),
        ).toThrow(
          /sets the host "0.0.0.0", but shares port \d+ with gateways that listen on the host "127.0.0.1"/,
        );
        expect(logError).toHaveBeenCalledTimes(1);
      });

      it('should refuse a gateway that sets a host on a port that listens on every address', () => {
        adapter.create(port, { path: '/a' });

        expect(() =>
          adapter.create(port, { path: '/b', host: '127.0.0.1' }),
        ).toThrow(/listen on every address/);
      });

      it('should warn about a gateway without a host on a port that listens on one host only', () => {
        adapter.create(port, { path: '/a', host: '127.0.0.1' });

        expect(() => adapter.create(port, { path: '/b' })).not.toThrow();
        expect(logWarn).toHaveBeenCalledTimes(1);
      });

      it('should accept gateways that set the same host', () => {
        adapter.create(port, { path: '/a', host: '127.0.0.1' });
        adapter.create(port, { path: '/b', host: '127.0.0.1' });

        expect(logError).not.toHaveBeenCalled();
        expect(logWarn).not.toHaveBeenCalled();
      });
    });

    it('should listen on the host from the options', async () => {
      adapter.create(port, { path: '/chat', host: '127.0.0.1' });
      const httpServer = adapter['httpServersRegistry'].get(port);
      if (!httpServer.listening) {
        await once(httpServer, 'listening');
      }

      expect(httpServer.address()).toMatchObject({
        address: '127.0.0.1',
        port,
      });
    });
  });

  describe('gracefulShutdown', () => {
    const createMockSocket = (readyState = 1) => {
      const ws = Object.assign(new EventEmitter(), {
        readyState,
        bufferedAmount: 0,
        send: vi.fn((_payload: string, cb?: () => void) => cb?.()),
        close: vi.fn((_code?: number, _reason?: string) => {
          ws.readyState = 3;
          ws.emit('close');
        }),
        terminate: vi.fn(() => {
          ws.readyState = 3;
          ws.emit('close');
        }),
      });
      return ws;
    };

    const createMockServer = (clients: any[]) => ({
      clients: new Set(clients),
      close: vi.fn((cb?: (err?: Error) => void) => cb?.()),
    });

    it('should terminate clients immediately when gracefulShutdown is disabled (default)', async () => {
      const adapter = new WsAdapter();
      const ws = createMockSocket(1);
      const server = createMockServer([ws]);

      await adapter.close(server);

      expect(ws.terminate).toHaveBeenCalledTimes(1);
      expect(ws.close).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'should resolve for a server that is already closed (gracefulShutdown: %s)',
      async gracefulShutdown => {
        // e.g. a gateway closing its own server in onModuleDestroy(): a
        // rejection here would stop app.close() before the HTTP server closes
        const adapter = new WsAdapter(createServer(), { gracefulShutdown });
        const server = adapter.create(0, { path: '/closed' });
        await new Promise(resolve => server.close(resolve));

        await expect(adapter.close(server)).resolves.toBeUndefined();
        await adapter.dispose();
      },
    );

    it('should block new frames, drain in-flight handler and pending reply, then close with 1001', async () => {
      const adapter = new WsAdapter(undefined, {
        gracefulShutdown: true,
        gracePeriod: 5000,
      });
      const ws = createMockSocket(1);
      let finishSend!: () => void;
      ws.send.mockImplementation((_payload: string, cb?: () => void) => {
        finishSend = () => cb?.();
      });

      const response$ = new Subject<any>();
      const secondHandler = vi.fn(() => of('ignored'));
      adapter.bindMessageHandlers(
        ws,
        [
          {
            message: 'slow',
            methodName: 'slow',
            callback: () => response$,
            isAckHandledManually: false,
          },
          {
            message: 'after-close',
            methodName: 'after-close',
            callback: secondHandler,
            isAckHandledManually: false,
          },
        ] as any,
        data => data,
      );

      // Start an in-flight handler before close()
      ws.emit('message', { data: JSON.stringify({ event: 'slow', data: {} }) });

      const server = createMockServer([ws]);
      const closePromise = adapter.close(server);

      // New frames arriving during drain must be dropped
      ws.emit('message', {
        data: JSON.stringify({ event: 'after-close', data: {} }),
      });
      expect(secondHandler).not.toHaveBeenCalled();
      expect(ws.close).not.toHaveBeenCalled();

      // Emit response and complete handler, while send() callback is still pending
      response$.next({ ok: true });
      response$.complete();
      await Promise.resolve();
      expect(ws.send).toHaveBeenCalledTimes(1);
      expect(ws.close).not.toHaveBeenCalled();

      // Complete pending send reply -> socket closes cleanly with 1001
      finishSend();
      await closePromise;

      expect(ws.close).toHaveBeenCalledWith(1001, 'Going Away');
      expect(ws.terminate).not.toHaveBeenCalled();
    });

    describe('with a real client', () => {
      const listen = async (
        options: { gracePeriod: number },
        callback: () => Observable<any>,
      ) => {
        const httpServer = createServer();
        const adapter = new WsAdapter(httpServer, {
          gracefulShutdown: true,
          ...options,
        });
        const server = adapter.create(0, { path: '/live' });
        adapter.bindClientConnect(server, (client: WebSocket) =>
          adapter.bindMessageHandlers(
            client,
            [
              {
                message: 'slow',
                methodName: 'slow',
                callback,
                isAckHandledManually: false,
              },
            ] as any,
            data => data,
          ),
        );
        await new Promise<void>(resolve =>
          httpServer.listen(0, '127.0.0.1', resolve),
        );
        const { port } = httpServer.address() as AddressInfo;
        const url = `ws://127.0.0.1:${port}/live`;
        const client = new WebSocket(url);
        await once(client, 'open');
        const teardown = async () => {
          client.terminate();
          await adapter.dispose();
          await new Promise(resolve => httpServer.close(resolve));
        };
        return { adapter, server, client, url, teardown };
      };

      it('should send the pending reply, refuse new upgrades, then close the client with 1001', async () => {
        const reply$ = new Subject<any>();
        let handlerStarted!: () => void;
        const started = new Promise<void>(resolve => {
          handlerStarted = resolve;
        });
        const { adapter, server, client, url, teardown } = await listen(
          { gracePeriod: 5000 },
          () => {
            handlerStarted();
            return reply$;
          },
        );
        try {
          const messages: string[] = [];
          client.on('message', data => messages.push(data.toString()));
          const closed = once(client, 'close');
          client.send(JSON.stringify({ event: 'slow', data: {} }));
          await started;

          const closing = adapter.close(server);

          const late = new WebSocket(url);
          // ws reports the aborted handshake once more as an error
          late.on('error', () => undefined);
          const [, response] = await once(late, 'unexpected-response');
          expect(response.statusCode).toBe(503);
          late.terminate();

          reply$.next({ event: 'slow', data: 'done' });
          reply$.complete();
          await closing;

          const [code] = await closed;
          expect(messages).toEqual([
            JSON.stringify({ event: 'slow', data: 'done' }),
          ]);
          expect(code).toBe(1001);
        } finally {
          await teardown();
        }
      });

      it('should terminate a client whose handler outlasts the grace period', async () => {
        let handlerStarted!: () => void;
        const started = new Promise<void>(resolve => {
          handlerStarted = resolve;
        });
        const { adapter, server, client, teardown } = await listen(
          { gracePeriod: 50 },
          () => {
            handlerStarted();
            return new Subject<any>();
          },
        );
        const warn = vi
          .spyOn(adapter['logger'], 'warn')
          .mockImplementation(() => undefined);
        try {
          const closed = once(client, 'close');
          client.send(JSON.stringify({ event: 'slow', data: {} }));
          await started;

          await adapter.close(server);

          const [code] = await closed;
          expect(code).toBe(1006);
          expect(warn).toHaveBeenCalledOnce();
        } finally {
          await teardown();
        }
      });
    });

    it('should reject new upgrades with HTTP 503 while draining on a shared HTTP server', async () => {
      const httpServer = createServer();
      const adapter = new WsAdapter(httpServer, {
        gracefulShutdown: true,
        gracePeriod: 5000,
      });
      const wsServer = adapter.create(0, { path: '/live' });

      const activeWs = createMockSocket(1);
      activeWs.close.mockImplementation(() => {
        // Stay open until we finish verifying the 503 upgrade rejection
      });
      wsServer.clients.add(activeWs as any);

      const closePromise = adapter.close(wsServer);

      const socket = Object.assign(new EventEmitter(), {
        end: vi.fn(),
        destroy: vi.fn(),
      });
      httpServer.emit(
        'upgrade',
        { url: '/live', headers: { host: 'localhost' } },
        socket,
        Buffer.alloc(0),
      );

      expect(socket.end).toHaveBeenCalledTimes(1);
      expect(socket.end.mock.calls[0][0]).toContain(
        'HTTP/1.1 503 Service Unavailable',
      );

      activeWs.readyState = 3;
      activeWs.emit('close');
      wsServer.clients.delete(activeWs as any);
      wsServer.emit('close');
      await closePromise;
      await adapter.dispose();
    });

    it('should forcibly terminate remaining clients and log one aggregate warning after gracePeriod', async () => {
      vi.useFakeTimers();
      try {
        const adapter = new WsAdapter(undefined, {
          gracefulShutdown: true,
          gracePeriod: 200,
        });
        const warnSpy = vi
          .spyOn(adapter['logger'], 'warn')
          .mockImplementation(() => undefined);

        const ws1 = createMockSocket(1);
        const ws2 = createMockSocket(1);
        ws1.close.mockImplementation(() => undefined);
        ws2.close.mockImplementation(() => undefined);
        const server = createMockServer([ws1, ws2]);

        const closePromise = adapter.close(server);
        await vi.advanceTimersByTimeAsync(199);
        expect(ws1.terminate).not.toHaveBeenCalled();
        expect(ws2.terminate).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await closePromise;

        expect(ws1.terminate).toHaveBeenCalledTimes(1);
        expect(ws2.terminate).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain('2 remaining WebSocket');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
