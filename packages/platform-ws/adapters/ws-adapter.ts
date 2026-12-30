import { type INestApplicationContext, Logger } from '@nestjs/common';
import { AbstractWsAdapter } from '@nestjs/websockets';
import { AsyncResource } from 'async_hooks';
import * as http from 'http';
import type { Socket } from 'net';
import type { Duplex } from 'stream';
import { defer, EMPTY, fromEvent, Observable } from 'rxjs';
import {
  catchError,
  filter,
  finalize,
  first,
  share,
  takeUntil,
} from 'rxjs/operators';
import { WebSocketServer } from 'ws';
import { isFunction, isNil, normalizePath } from '@nestjs/common/internal';
import {
  CLOSE_EVENT,
  CONNECTION_EVENT,
  ERROR_EVENT,
} from '@nestjs/websockets/internal';
import type { MessageMappingProperties } from '@nestjs/websockets';
import { match } from 'path-to-regexp';
import { mergeMapBounded } from '../utils/merge-map-bounded.util.js';

enum READY_STATE {
  CONNECTING_STATE = 0,
  OPEN_STATE = 1,
  CLOSING_STATE = 2,
  CLOSED_STATE = 3,
}

type HttpServerRegistryKey = number;
type HttpServerRegistryEntry = any;
type WsServerRegistryKey = number;
type WsServerRegistryEntry = any[];
type UpgradeListener = (
  request: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void;
type UpgradeHook = (...args: any[]) => any;
type WsData = string | Buffer | ArrayBuffer | Buffer[];
type WsMessageParser = (data: WsData) => { event: string; data: any } | void;
/**
 * @publicApi
 */
export type WsAdapterOptions = {
  messageParser?: WsMessageParser;
  /**
   * How many messages a client may have handled at the same time. Later ones
   * wait for their turn. Set it to `Infinity` to lift the limit.
   *
   * @default 1000
   */
  maxConcurrentMessages?: number;
  /**
   * How many bytes may be queued for a client that does not read what it is
   * sent before it is disconnected. Set it to `0` to lift the limit.
   *
   * The queue is measured when the client sends a message and when a handler
   * replies to it. What a gateway sends by itself, e.g. a broadcast over
   * `server.clients` or a push from `handleConnection()`, goes to `ws`
   * directly and is not measured for a client that sends nothing: check
   * `client.bufferedAmount` before sending to such clients.
   *
   * @default 134217728 (128 MB)
   */
  maxSendBufferSize?: number;
  /**
   * How many milliseconds an upgrade request for a path that no gateway serves
   * is left open when another `upgrade` listener on the same server may claim
   * it. A socket that no listener has both answered and started to read by
   * then is closed. Raise it when another listener answers the handshake late,
   * for example after a slow authentication, or set it to `0` to leave such
   * sockets to the other listeners entirely.
   *
   * @default 1000
   */
  unclaimedUpgradeTimeout?: number;
  /**
   * The largest message, in bytes, a client may send. A client that sends a
   * larger one is disconnected with the close code 1009. The `maxPayload`
   * option of a gateway takes precedence. Set it to `0` to lift the limit.
   *
   * @default 1048576 (1 MB)
   */
  maxPayload?: number;
  /**
   * When `true`, `close()` stops accepting new connections (an upgrade request
   * on a server shared with the HTTP adapter gets HTTP 503, a dedicated port
   * stops listening), ignores new messages from connected clients, waits up to
   * `gracePeriod` milliseconds for in-flight message handlers and pending
   * replies to finish, and closes each socket with code 1001 ("Going Away").
   * Sockets still open once `gracePeriod` has passed are terminated.
   *
   * @default false
   */
  gracefulShutdown?: boolean;
  /**
   * Maximum time in milliseconds to wait for active message handlers, pending
   * replies, and clean WebSocket close handshakes during graceful shutdown
   * before forcibly terminating remaining clients.
   *
   * @default 10000
   */
  gracePeriod?: number;
};

const UNDERLYING_HTTP_SERVER_PORT = 0;
// How many messages of a client are handled at the same time. Kept here, like
// mergeMapBounded(), so that this package still loads with an older
// `@nestjs/websockets`.
const DEFAULT_MAX_CONCURRENT_MESSAGES = 1000;
// Reading from a client stops while more than this is queued for it
const SEND_BUFFER_HIGH_WATER_MARK = 1024 * 1024;
const DEFAULT_MAX_SEND_BUFFER_SIZE = 128 * 1024 * 1024;
const DEFAULT_UNCLAIMED_UPGRADE_TIMEOUT = 1000;
// How often a client that is not read from is pinged, to find out whether it
// is still there. One that has left is noticed by the second ping at the
// latest: the first may still be accepted, and answered with a reset.
const PAUSED_CLIENT_PING_INTERVAL = 5000;
// ws takes up to 100 MB by default, and the default parser runs JSON.parse()
// on the whole message at once, before any guard can run
const DEFAULT_MAX_PAYLOAD = 1024 * 1024;
const DEFAULT_GRACE_PERIOD = 10000;
const MAX_TIMEOUT = 2_147_483_647;
const WS_GOING_AWAY_CODE = 1001;
const WS_GOING_AWAY_REASON = 'Going Away';
// `WS_PATH_PARAMS` of `@nestjs/websockets`, the key the path params of a client
// are stored under. Taken from the symbol registry rather than imported, so
// that this package still loads with an older `@nestjs/websockets`.
const WS_PATH_PARAMS = Symbol.for('nestjs:ws-path-params');

function isDynamicPath(path: string): boolean {
  return path.includes(':') || path.includes('*') || path.includes('{');
}

/**
 * A limit that is missing, or that is not a number (e.g. NaN from
 * "Number(process.env.UNSET)"), gets its default: none of the checks on a
 * limit trips for NaN, so keeping it would turn the limit off. 0 and
 * Infinity are kept.
 */
function resolveLimit(value: number | undefined, defaultValue: number) {
  return value == null || isNaN(value) ? defaultValue : value;
}

// Kept out of the class so that an adapter can be compared against it to tell
// whether the parser in use is still the built-in one.
const defaultMessageParser: WsMessageParser = (data: WsData) => {
  if (Array.isArray(data)) {
    // A UTF-8 character can span fragments. Decode the message as a whole.
    data = Buffer.concat(data);
  } else if (data instanceof ArrayBuffer) {
    data = Buffer.from(data);
  }
  return JSON.parse(data.toString());
};

// What ws answers on the servers it creates itself. A request left without an
// answer keeps its connection open, and Node goes on queueing the requests
// pipelined behind it until the heap runs out.
const rejectNonUpgradeRequest: http.RequestListener = (_, res) => {
  const body = http.STATUS_CODES[426]!;
  res.writeHead(426, {
    'Content-Length': body.length,
    'Content-Type': 'text/plain',
  });
  res.end(body);
};

/**
 * @publicApi
 */
export class WsAdapter extends AbstractWsAdapter {
  protected readonly logger = new Logger(WsAdapter.name);
  protected readonly httpServersRegistry = new Map<
    HttpServerRegistryKey,
    HttpServerRegistryEntry
  >();
  protected readonly wsServersRegistry = new Map<
    WsServerRegistryKey,
    WsServerRegistryEntry
  >();
  private readonly upgradeListenersRegistry = new Map<
    HttpServerRegistryKey,
    UpgradeListener
  >();
  // The "host" each port opened here listens on: that of the gateway the port
  // was opened for, which every other gateway on the port shares
  private readonly hostsRegistry = new Map<
    HttpServerRegistryKey,
    string | undefined
  >();
  protected messageParser: WsMessageParser = defaultMessageParser;
  protected readonly maxConcurrentMessages: number;
  protected readonly maxSendBufferSize: number;
  protected readonly unclaimedUpgradeTimeout: number;
  protected readonly maxPayload: number;
  protected readonly gracefulShutdown: boolean;
  protected readonly gracePeriod: number;
  // How many gateways hold each client back. Gateways that share a server
  // bind their handlers to the same client, and a single resume() undoes
  // every pause().
  private readonly pauseRequests = new WeakMap<object, number>();
  // Upgrade requests whose "handleProtocols" threw, which ws goes on to
  // complete anyway
  private readonly refusedUpgrades = new WeakSet<object>();
  private readonly closingServers = new WeakSet<object>();
  // The HTTP servers created for gateways on a port of their own without a
  // path, by the server of each
  private readonly ownHttpServers = new WeakMap<object, http.Server>();
  private readonly closingHttpServers = new WeakMap<
    http.Server,
    Promise<void>
  >();
  private readonly clientClosing = new WeakSet<object>();
  private readonly clientActiveHandlers = new WeakMap<object, number>();
  private readonly clientPendingReplies = new WeakMap<object, number>();
  private readonly clientDrainWaiters = new WeakMap<object, Set<() => void>>();

  constructor(
    appOrHttpServer?: INestApplicationContext | object,
    options?: WsAdapterOptions,
  ) {
    super(appOrHttpServer);

    if (options?.messageParser) {
      this.messageParser = options.messageParser;
    }
    this.maxConcurrentMessages = resolveLimit(
      options?.maxConcurrentMessages,
      DEFAULT_MAX_CONCURRENT_MESSAGES,
    );
    this.maxSendBufferSize = resolveLimit(
      options?.maxSendBufferSize,
      DEFAULT_MAX_SEND_BUFFER_SIZE,
    );
    this.unclaimedUpgradeTimeout = resolveLimit(
      options?.unclaimedUpgradeTimeout,
      DEFAULT_UNCLAIMED_UPGRADE_TIMEOUT,
    );
    this.maxPayload = resolveLimit(options?.maxPayload, DEFAULT_MAX_PAYLOAD);
    this.gracefulShutdown = Boolean(options?.gracefulShutdown);
    const rawGracePeriod = resolveLimit(
      options?.gracePeriod,
      DEFAULT_GRACE_PERIOD,
    );
    this.gracePeriod = Math.min(Math.max(0, rawGracePeriod), MAX_TIMEOUT);
  }

  public create(
    port: number,
    options?: Record<string, any> & {
      namespace?: string;
      server?: any;
      path?: string;
    },
  ) {
    const { server, path, ...wsOptions } = (options ?? {}) as {
      namespace?: string;
      server?: any;
      path?: string;
      host?: string;
      backlog?: number;
      maxPayload?: number;
      verifyClient?: UpgradeHook;
      handleProtocols?: UpgradeHook;
    };
    // A copy, so the gateway's options are left as they are. ws reads an
    // undefined (or NaN) "maxPayload" as no limit at all.
    wsOptions.maxPayload = resolveLimit(wsOptions.maxPayload, this.maxPayload);
    this.guardUpgradeHooks(wsOptions);
    this.ensureNoNamespace(wsOptions);
    this.ensureNoIgnoredAllowRequest(wsOptions);

    if (port === UNDERLYING_HTTP_SERVER_PORT && this.httpServer) {
      this.ensureHttpServerExists(port, this.httpServer);
      const wsServer = this.bindErrorHandler(
        new WebSocketServer({
          noServer: true,
          ...wsOptions,
        }),
      );

      this.addWsServerToRegistry(wsServer, port, path!);
      return wsServer;
    }

    if (server) {
      return server;
    }
    if (path && port !== UNDERLYING_HTTP_SERVER_PORT) {
      // Multiple servers with different paths
      // sharing a single HTTP/S server running on different port
      // than a regular HTTP application
      const httpServer = this.ensureHttpServerExists(port);
      if (httpServer) {
        // ws listens with "host" and "backlog" only on a server it creates
        // itself, and the one below has none (noServer)
        httpServer.listen(port, wsOptions.host, wsOptions.backlog);
        this.hostsRegistry.set(port, wsOptions.host);
      } else {
        this.ensureSameHost(port, path, wsOptions.host);
      }

      const wsServer = this.bindErrorHandler(
        new WebSocketServer({
          noServer: true,
          ...wsOptions,
        }),
      );
      this.addWsServerToRegistry(wsServer, port, path);
      return wsServer;
    }
    // The HTTP server is created here rather than by ws, which keeps its own
    // to itself, so that closeServer() can close its idle connections too
    const httpServer = http.createServer(rejectNonUpgradeRequest);
    const wsServer = this.bindErrorHandler(
      new WebSocketServer({
        server: httpServer,
        path,
        ...wsOptions,
      }),
    );
    this.ownHttpServers.set(wsServer, httpServer);
    // ws does not close a server it was given, and a gateway may close its
    // server by itself, which used to free the port
    wsServer.once(CLOSE_EVENT, () => void this.closeOwnHttpServer(httpServer));
    httpServer.listen(port, wsOptions.host, wsOptions.backlog);
    return wsServer;
  }

  /**
   * Creates the server of a gateway without a port in an application without
   * an HTTP server, such as a standalone microservice. It does not listen,
   * so no client ever connects to it.
   */
  public createWithoutListener(
    options?: Record<string, any> & {
      namespace?: string;
      server?: any;
      path?: string;
    },
  ) {
    const { server: _, path: __, ...wsOptions } = options ?? {};
    this.ensureNoNamespace(wsOptions);
    return this.bindErrorHandler(
      new WebSocketServer({ ...wsOptions, noServer: true }),
    );
  }

  private ensureNoNamespace(options: { namespace?: string }) {
    if (options.namespace) {
      const error = new Error(
        '"WsAdapter" does not support namespaces. If you need namespaces in your project, consider using the "@nestjs/platform-socket.io" package instead.',
      );
      this.logger.error(error);
      throw error;
    }
  }

  /**
   * "allowRequest" is the connection check of socket.io, which ws knows
   * nothing of, so a gateway that sets it alone would admit every client.
   */
  private ensureNoIgnoredAllowRequest(options: {
    allowRequest?: unknown;
    verifyClient?: unknown;
  }) {
    if (isFunction(options.allowRequest) && !options.verifyClient) {
      const error = new Error(
        '"WsAdapter" does not call "allowRequest", a Socket.IO option, so this gateway would admit every client. Use "verifyClient" to check clients with "WsAdapter".',
      );
      this.logger.error(error);
      throw error;
    }
  }

  /**
   * ws calls "verifyClient" and "handleProtocols" while it handles an upgrade
   * request, and catches nothing they throw. On a server that ws creates
   * itself (a port without a path) nothing else does either, and a promise
   * that "verifyClient" returns is not waited for on any server. An error in
   * a gateway's check of what a client sent would end the process, and
   * without a callback, a promise would let every client in. Here an error is
   * logged and the client is refused, and a promise is waited for.
   */
  protected guardUpgradeHooks(wsOptions: {
    verifyClient?: UpgradeHook;
    handleProtocols?: UpgradeHook;
  }) {
    const { verifyClient, handleProtocols } = wsOptions;
    if (isFunction(verifyClient)) {
      // ws tells the two forms apart the same way
      const takesCallback = verifyClient.length === 2;
      wsOptions.verifyClient = (info: unknown, callback: UpgradeHook) => {
        // A function that fails after it has called back must not answer
        // again
        let isSettled = false;
        const settle = (...verdict: unknown[]) => {
          if (!isSettled) {
            isSettled = true;
            callback(...verdict);
          }
        };
        const refuse = (err: unknown) => {
          this.logger.error(err);
          settle(false, 500);
        };
        let result: any;
        try {
          result = takesCallback
            ? verifyClient(info, settle)
            : verifyClient(info);
        } catch (err) {
          return refuse(err);
        }
        if (isFunction(result?.then)) {
          Promise.resolve(result)
            .then(verdict => !takesCallback && settle(verdict))
            .catch(refuse);
        } else if (!takesCallback) {
          settle(result);
        }
      };
    }
    if (isFunction(handleProtocols)) {
      wsOptions.handleProtocols = (
        protocols: Set<string>,
        request: http.IncomingMessage,
      ) => {
        try {
          return handleProtocols(protocols, request);
        } catch (err) {
          // ws completes the handshake whatever this returns, without a
          // subprotocol for a falsy value, so the client is cut off here and
          // its connection is not handed to the gateway (bindClientConnect)
          this.logger.error(err);
          this.refusedUpgrades.add(request);
          request.socket.destroy();
          return false;
        }
      };
    }
  }

  public bindClientConnect(server: any, callback: Function) {
    server.on(CONNECTION_EVENT, (client: any, request: any, ...rest: any[]) => {
      if (request && this.refusedUpgrades.has(request)) {
        return;
      }
      callback(client, request, ...rest);
    });
  }

  /**
   * Gateways with a port of their own and different paths share one server,
   * which listens on the "host" of the gateway it was opened for. A gateway
   * that joins it with another "host" would be served on addresses its own
   * "host" was meant to keep it off, so the application does not start.
   */
  private ensureSameHost(port: number, path: string, host?: string) {
    const listeningHost = this.hostsRegistry.get(port);
    if (host === listeningHost) {
      return;
    }
    if (isNil(host)) {
      this.logger.warn(
        `The gateway with the path "${path}" sets no "host", but shares port ${port} with gateways that listen on the host "${listeningHost}" only, so it does too.`,
      );
      return;
    }
    const error = new Error(
      `The gateway with the path "${path}" sets the host "${host}", but shares port ${port} with gateways that listen on ${isNil(listeningHost) ? 'every address' : `the host "${listeningHost}"`}. Set the same "host" on every gateway of a port, or give the gateway a port of its own.`,
    );
    this.logger.error(error);
    throw error;
  }

  public bindMessageHandlers(
    client: any,
    handlers: MessageMappingProperties[],
    transform: (data: any) => Observable<any>,
  ) {
    const handlersMap = new Map<string, MessageMappingProperties>();
    handlers.forEach(handler => handlersMap.set(handler.message, handler));

    // ws reads everything a client sends, whether or not its messages can be
    // handled yet and whether or not it reads the replies. Reading stops while
    // messages wait for their turn, or while replies the client has not read
    // pile up, and resumes once it has caught up with every gateway whose
    // handlers are bound to it.
    let isBacklogged = false;
    let pendingReplies = 0;
    let isPaused = false;
    // A socket that is neither read from nor written to does not learn that
    // the client has left, as the end of the connection waits behind the data
    // not read yet, so "close" never comes. Handlers that never complete would
    // then keep the client paused, and themselves running, for good. So a
    // client that is not read from is pinged from time to time: the write
    // fails once the client is gone, which closes the socket. A client with
    // data queued for it has a write pending already.
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    const pingPausedClient = () => {
      if (client.readyState !== READY_STATE.OPEN_STATE) {
        clearInterval(pingTimer);
      } else if (!client.bufferedAmount) {
        client.ping?.();
      }
    };
    const clientScope = new AsyncResource('WsAdapter.client');
    // What an exception filter sends to the client is not a reply of the
    // adapter's, so no write callback says when it has gone out. A ping sent
    // after it does: it is written once everything queued before it is.
    let isProbingSendBuffer = false;
    const probeSendBuffer = () => {
      if (
        isProbingSendBuffer ||
        pendingReplies > 0 ||
        client.readyState !== READY_STATE.OPEN_STATE ||
        !isFunction(client.ping) ||
        !(client.bufferedAmount > SEND_BUFFER_HIGH_WATER_MARK)
      ) {
        return;
      }
      isProbingSendBuffer = true;
      client.ping(undefined, undefined, () => {
        isProbingSendBuffer = false;
        updatePaused();
      });
      updatePaused();
    };
    const updatePaused = () => {
      const shouldPause =
        isBacklogged ||
        ((pendingReplies > 0 || isProbingSendBuffer) &&
          client.bufferedAmount > SEND_BUFFER_HIGH_WATER_MARK);
      if (shouldPause === isPaused) {
        return;
      }
      isPaused = shouldPause;
      clearInterval(pingTimer);
      if (isPaused) {
        pingTimer = setInterval(pingPausedClient, PAUSED_CLIENT_PING_INTERVAL);
        pingTimer.unref?.();
      }
      const pauseRequests =
        (this.pauseRequests.get(client) ?? 0) + (isPaused ? 1 : -1);
      this.pauseRequests.set(client, pauseRequests);
      if (isPaused && pauseRequests === 1) {
        client.pause?.();
      } else if (!isPaused && pauseRequests === 0) {
        // Frames read while the client was paused are emitted from here, in
        // the async context of whatever let it go on, e.g. a write callback
        // of another client's reply, so it is resumed in its own
        clientScope.runInAsyncScope(() => client.resume?.());
      }
    };

    const close$ = fromEvent(client, CLOSE_EVENT).pipe(share(), first());
    const source$ = fromEvent(client, 'message').pipe(
      // ws still emits what a client sent before it got the close frame, e.g.
      // after handleConnection() called client.close(). Like socket.io does
      // for a disconnected socket, drop those instead of handling them.
      filter(
        () =>
          !this.clientClosing.has(client) &&
          client.readyState === READY_STATE.OPEN_STATE,
      ),
      filter(() => this.ensureSendBufferWithinLimit(client)),
      // How many messages are pending at once is up to the client: ws emits
      // all the messages of a read before any handler can settle.
      mergeMapBounded(
        data =>
          defer(() => {
            // A message that had to wait was only checked when it arrived.
            // Since then a handler of an earlier one may have closed the
            // client, and "close" is not emitted before the closing handshake
            // ends, which a paused client with waiting messages holds up.
            if (client.readyState !== READY_STATE.OPEN_STATE) {
              return EMPTY;
            }
            this.incrementClientWork(client, this.clientActiveHandlers);
            return this.bindMessageHandler(data, handlersMap, transform).pipe(
              filter(result => !isNil(result)),
              // a handler that rejects through an error filter that rethrows
              // would error the client's stream and silence every later message;
              // that rethrow is an app bug, so it gets logged, not dropped silently
              catchError(err => {
                this.logger.error(err);
                return EMPTY;
              }),
              finalize(() => {
                this.decrementClientWork(client, this.clientActiveHandlers);
                probeSendBuffer();
              }),
            );
          }),
        this.maxConcurrentMessages,
        backlogged => {
          isBacklogged = backlogged;
          updatePaused();
        },
      ),
      takeUntil(close$),
      finalize(() => clearInterval(pingTimer)),
    );
    const onMessage = (response: any) => {
      if (client.readyState !== READY_STATE.OPEN_STATE) {
        return;
      }
      // JSON.stringify throws on circular structures and BigInts, and on
      // client-controlled payloads nested deep enough to overflow its native
      // recursion (JSON.parse accepts any depth). A throw here escapes the
      // subscriber, which RxJS rethrows asynchronously, killing the process.
      let payload: string;
      try {
        payload = JSON.stringify(response);
      } catch (err) {
        this.logger.error(err);
        return;
      }
      pendingReplies++;
      this.incrementClientWork(client, this.clientPendingReplies);
      let replySettled = false;
      const settleReply = () => {
        if (replySettled) {
          return;
        }
        replySettled = true;
        pendingReplies--;
        this.decrementClientWork(client, this.clientPendingReplies);
        updatePaused();
      };
      client.send(payload, settleReply);
      if (this.ensureSendBufferWithinLimit(client)) {
        updatePaused();
      }
    };
    source$.subscribe(onMessage);
  }

  public bindMessageHandler(
    buffer: any,
    handlersMap: Map<string, MessageMappingProperties>,
    transform: (data: any) => Observable<any>,
  ): Observable<any> {
    let message: ReturnType<WsMessageParser>;
    try {
      message = this.messageParser(buffer.data);
    } catch (err) {
      // A custom parser that throws is an application bug, and swallowing it
      // leaves no trace of it anywhere. The default parser, on the other hand,
      // throws on client-controlled input, so reporting that one would turn a
      // public socket into a log flood target. A custom parser that wants a
      // frame dropped silently can return nothing, which is handled below.
      if (this.messageParser !== defaultMessageParser) {
        this.logger.error(err);
      }
      return EMPTY;
    }
    if (!message) {
      return EMPTY;
    }

    const messageHandler = handlersMap.get(message.event);
    if (!messageHandler) {
      // An unrecognised event is an expected condition on a public socket,
      // not an error. It used to reach the catch below as a TypeError.
      return EMPTY;
    }

    try {
      return transform(messageHandler.callback(message.data, message.event));
    } catch {
      // Kept deliberately: a synchronous throw here would otherwise propagate
      // through the mergeMap in bindMessageHandlers and tear down the client's
      // source stream, silencing every subsequent message from that client.
      return EMPTY;
    }
  }

  /**
   * Not reading from a client keeps it from asking for more, but what is
   * already on its way to it still queues up: the replies to the messages
   * being handled, values of Observables returned by handlers, and what
   * exception filters send. This caps how much may be held for one client,
   * like "maxSendBufferSize" of the TCP transport. Returns `false` once the
   * client has been closed for exceeding it.
   */
  protected ensureSendBufferWithinLimit(client: any): boolean {
    const bufferedAmount = client.bufferedAmount;
    if (!this.maxSendBufferSize || !(bufferedAmount > this.maxSendBufferSize)) {
      return true;
    }
    // The queue is dropped only once the socket has closed, so a client that
    // is already closing is not closed and reported again
    if (client.readyState === READY_STATE.OPEN_STATE) {
      this.logger.warn(
        `Closing a client with ${bufferedAmount} bytes queued for it, more than "maxSendBufferSize" (${this.maxSendBufferSize})`,
      );
      client.terminate();
    }
    return false;
  }

  public bindErrorHandler(server: any) {
    server.on(CONNECTION_EVENT, (ws: any) =>
      ws.on(ERROR_EVENT, (err: any) => this.logger.error(err)),
    );
    server.on(ERROR_EVENT, (err: any) => this.logger.error(err));
    return server;
  }

  public bindClientDisconnect(client: any, callback: Function) {
    if (typeof client.once === 'function') {
      client.once(CLOSE_EVENT, callback);
      return;
    }
    client.on(CLOSE_EVENT, callback);
  }

  public async close(server: any) {
    if (!this.gracefulShutdown) {
      const closeEventSignal = this.closeServer(server);
      if (server.clients) {
        for (const ws of server.clients) {
          ws.terminate();
        }
      }
      await closeEventSignal;
      return;
    }

    this.closingServers.add(server);
    const closeEventSignal = this.closeServer(server);
    const clients: any[] = server.clients ? [...server.clients] : [];
    if (clients.length > 0) {
      await this.drainAndCloseClients(clients);
    }
    await closeEventSignal;
  }

  private incrementClientWork(
    client: object,
    counter: WeakMap<object, number>,
  ) {
    counter.set(client, (counter.get(client) ?? 0) + 1);
  }

  private decrementClientWork(
    client: object,
    counter: WeakMap<object, number>,
  ) {
    const next = (counter.get(client) ?? 0) - 1;
    if (next > 0) {
      counter.set(client, next);
      return;
    }
    counter.delete(client);
    if (this.getClientWorkCount(client) === 0) {
      const waiters = this.clientDrainWaiters.get(client);
      if (waiters) {
        this.clientDrainWaiters.delete(client);
        waiters.forEach(resolve => resolve());
      }
    }
  }

  private getClientWorkCount(client: object): number {
    return (
      (this.clientActiveHandlers.get(client) ?? 0) +
      (this.clientPendingReplies.get(client) ?? 0)
    );
  }

  private closeServer(server: any): Promise<void> {
    // ws only reports an error for a server that is not running (e.g., one a
    // gateway closed itself), which is the state this is after anyway. Like
    // AbstractWsAdapter, it resolves, as a rejection would stop app.close()
    // before the HTTP server is closed.
    const wsServerClosed = new Promise<void>(resolve =>
      server.close(() => resolve()),
    );
    const httpServer = this.ownHttpServers.get(server);
    if (!httpServer) {
      return wsServerClosed;
    }
    this.ownHttpServers.delete(server);
    return Promise.all([
      wsServerClosed,
      this.closeOwnHttpServer(httpServer),
    ]).then(() => undefined);
  }

  /**
   * An HTTP server created here only ever answers 426, so there is nothing to
   * wait for on its connections. Node's close() waits for a connection that
   * has not sent a request yet, e.g. a client that connected and said nothing,
   * so those are closed rather than left to hold up the shutdown. Upgraded
   * clients are no longer connections of the HTTP server.
   */
  private closeOwnHttpServer(httpServer: http.Server): Promise<void> {
    let closed = this.closingHttpServers.get(httpServer);
    if (!closed) {
      closed = new Promise<void>(resolve => httpServer.close(() => resolve()));
      this.closingHttpServers.set(httpServer, closed);
      httpServer.closeAllConnections?.();
    }
    return closed;
  }

  private async drainAndCloseClients(clients: any[]): Promise<void> {
    const cleanups: Array<() => void> = [];
    let timedOut = false;

    const waitForClose = (ws: any): Promise<void> => {
      if (ws.readyState === READY_STATE.CLOSED_STATE) {
        return Promise.resolve();
      }
      return new Promise<void>(resolve => {
        const onClose = () => resolve();
        ws.once(CLOSE_EVENT, onClose);
        cleanups.push(() => ws.removeListener(CLOSE_EVENT, onClose));
      });
    };

    const waitForDrain = (ws: any): Promise<void> => {
      if (
        this.getClientWorkCount(ws) === 0 ||
        ws.readyState === READY_STATE.CLOSED_STATE
      ) {
        return Promise.resolve();
      }
      return new Promise<void>(resolve => {
        let settled = false;
        const done = () => {
          if (settled) {
            return;
          }
          settled = true;
          ws.removeListener(CLOSE_EVENT, done);
          const set = this.clientDrainWaiters.get(ws);
          set?.delete(done);
          if (set?.size === 0) {
            this.clientDrainWaiters.delete(ws);
          }
          resolve();
        };
        let waiters = this.clientDrainWaiters.get(ws);
        if (!waiters) {
          waiters = new Set();
          this.clientDrainWaiters.set(ws, waiters);
        }
        waiters.add(done);
        ws.once(CLOSE_EVENT, done);
        cleanups.push(done);
      });
    };

    const clientPromises = clients.map(async ws => {
      this.clientClosing.add(ws);
      await waitForDrain(ws);
      if (timedOut) {
        return;
      }
      if (ws.readyState === READY_STATE.OPEN_STATE) {
        const closed = waitForClose(ws);
        ws.close(WS_GOING_AWAY_CODE, WS_GOING_AWAY_REASON);
        await closed;
      } else if (ws.readyState === READY_STATE.CLOSING_STATE) {
        await waitForClose(ws);
      }
    });

    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>(resolve => {
      graceTimer = setTimeout(() => {
        timedOut = true;
        let terminated = 0;
        for (const ws of clients) {
          if (ws.readyState !== READY_STATE.CLOSED_STATE) {
            terminated++;
            ws.terminate();
          }
        }
        if (terminated > 0) {
          this.logger.warn(
            `Graceful shutdown timed out after ${this.gracePeriod}ms; forcibly terminating ${terminated} remaining WebSocket client(s).`,
          );
        }
        resolve();
      }, this.gracePeriod);
      graceTimer.unref?.();
    });

    try {
      await Promise.race([Promise.all(clientPromises), timeoutPromise]);
    } finally {
      clearTimeout(graceTimer);
      cleanups.forEach(fn => fn());
    }
  }

  public async dispose() {
    const closeEventSignals = Array.from(this.httpServersRegistry)
      .filter(([port]) => port !== UNDERLYING_HTTP_SERVER_PORT)
      .map(([_, server]) => this.closeOwnHttpServer(server));

    // A server passed in by the caller outlives this adapter, so the listener
    // added to it has to be taken off explicitly. Servers created here are
    // closed above and take their listeners with them.
    this.upgradeListenersRegistry.forEach((listener, port) =>
      this.httpServersRegistry.get(port)?.off('upgrade', listener),
    );

    await Promise.all(closeEventSignals);
    this.httpServersRegistry.clear();
    this.wsServersRegistry.clear();
    this.upgradeListenersRegistry.clear();
    this.hostsRegistry.clear();
  }

  public setMessageParser(parser: WsMessageParser) {
    this.messageParser = parser;
  }

  protected ensureHttpServerExists(
    port: number,
    httpServer = http.createServer(rejectNonUpgradeRequest),
  ) {
    if (this.httpServersRegistry.has(port)) {
      return;
    }
    this.httpServersRegistry.set(port, httpServer);

    const upgradeListener: UpgradeListener = (request, socket, head) => {
      let pathname: string;
      try {
        const baseUrl = 'ws://' + request.headers.host + '/';
        // Not "normalizePath()", which takes time quadratic in a run of slashes
        const { pathname: requestPath } = new URL(request.url!, baseUrl);
        pathname = requestPath.replace(/(?<=.)\/$/, '');
      } catch {
        return this.abortUpgrade(socket, 400);
      }
      // A listener of the "connection" event runs within handleUpgrade()
      let client: { terminate(): void } | undefined;
      try {
        const wsServersCollection = this.wsServersRegistry.get(port)!;

        let isRequestDelegated = false;
        for (const wsServer of wsServersCollection) {
          // A gateway with a dynamic path is matched with path-to-regexp, one
          // with a literal path is compared as it was before
          const matched = wsServer.matchPath
            ? wsServer.matchPath(pathname)
            : pathname === wsServer.path
              ? { params: {} }
              : undefined;
          if (!matched) {
            continue;
          }
          if (this.closingServers.has(wsServer)) {
            this.abortUpgrade(socket, 503);
            isRequestDelegated = true;
            break;
          }

          const params = { ...matched.params };
          (request as any).params = params;
          wsServer.handleUpgrade(request, socket, head, (ws: any) => {
            client = ws;
            (ws as any)[WS_PATH_PARAMS] = params;
            wsServer.emit('connection', ws, request);
          });
          isRequestDelegated = true;
          break;
        }
        // Another upgrade listener on the same server (e.g. GraphQL
        // subscriptions) may own this path, so the socket is closed only when
        // no other listener can claim it. Node removes its own listeners from
        // the socket before emitting "upgrade", so a connection reset on a
        // socket that nobody claims would raise an unhandled "error" event.
        if (!isRequestDelegated) {
          socket.on(ERROR_EVENT, () => socket.destroy());
          if (httpServer.listenerCount('upgrade') <= 1) {
            socket.destroy();
          } else if (this.unclaimedUpgradeTimeout > 0) {
            // A listener that claims the socket answers the handshake, so a
            // socket nothing has been written to by then is one that nobody
            // claimed. The HTTP server's timeouts no longer apply after
            // "upgrade", so it would otherwise stay open until the client
            // hangs up. engine.io handles the same case this way. The count
            // covers the whole connection, so on a keep-alive connection it
            // already includes the responses to earlier requests, but not one
            // to a request sent in the same read as the upgrade that a route
            // answers later. So a write alone does not show a claim: the
            // listener that takes the socket over also reads from it, while
            // Node hands it over with no reader.
            const writtenBeforeUpgrade = (socket as Socket).bytesWritten;
            setTimeout(() => {
              const isClaimed =
                (socket as Socket).bytesWritten > writtenBeforeUpgrade &&
                (socket.listenerCount('data') > 0 ||
                  socket.listenerCount('readable') > 0);
              if (socket.writable && !isClaimed) {
                socket.destroy();
              }
            }, this.unclaimedUpgradeTimeout).unref();
          }
        }
      } catch (err) {
        // What went wrong is for the logs, not for the client
        this.logger.error(err);
        if (client) {
          client.terminate();
        } else {
          this.abortUpgrade(socket, 500);
        }
      }
    };
    httpServer.on('upgrade', upgradeListener);
    this.upgradeListenersRegistry.set(port, upgradeListener);
    return httpServer;
  }

  /**
   * Answers an upgrade request with an error status and closes its socket.
   * Node hands the socket over without listeners of its own, and end() only
   * half-closes it. A client resetting the connection afterwards would raise
   * an unhandled 'error' event, and one that never closes would keep the
   * socket open. ws's own abortHandshake() does the same.
   */
  protected abortUpgrade(socket: Duplex, statusCode: number) {
    socket.on(ERROR_EVENT, () => socket.destroy());
    socket.once('finish', () => socket.destroy());
    socket.end(
      `HTTP/1.1 ${statusCode} ${http.STATUS_CODES[statusCode]}\r\n` +
        'Connection: close\r\nContent-Length: 0\r\n\r\n',
    );
  }

  protected addWsServerToRegistry<T extends Record<'path', string> = any>(
    wsServer: T,
    port: number,
    path: string,
  ) {
    const entries = this.wsServersRegistry.get(port) ?? [];
    const normalizedPath = normalizePath(path);
    wsServer.path = normalizedPath;

    if (isDynamicPath(normalizedPath)) {
      try {
        (wsServer as any).matchPath = match(normalizedPath, {
          sensitive: true,
          trailing: false,
        });
      } catch (err) {
        const error = new Error(
          `Invalid WebSocket gateway path "${normalizedPath}": ${(err as Error).message}. path-to-regexp v8 requires named wildcards (e.g. "/files/*path") and brace optional groups (e.g. "/files{/id}").`,
        );
        this.logger.error(error);
        throw error;
      }
    }

    entries.push(wsServer);
    this.wsServersRegistry.set(port, entries);
  }
}
