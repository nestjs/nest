import {
  AbstractWsAdapter,
  type MessageMappingProperties,
} from '@nestjs/websockets';
import {
  BehaviorSubject,
  defer,
  EMPTY,
  firstValueFrom,
  fromEvent,
  merge,
  Observable,
} from 'rxjs';
import {
  catchError,
  filter,
  finalize,
  first,
  map,
  share,
  takeUntil,
} from 'rxjs/operators';
import type { ServerResponse } from 'http';
import { Namespace, Server, ServerOptions, Socket } from 'socket.io';
import { types } from 'util';
import { type INestApplicationContext, Logger } from '@nestjs/common';
import { isFunction, isNil } from '@nestjs/common/internal';
import { DISCONNECT_EVENT } from '@nestjs/websockets/internal';
import { hasRepeatedBinary } from '../utils/has-repeated-binary.util.js';
import { mergeMapBounded } from '../utils/merge-map-bounded.util.js';

// How many messages of one event a client may have handled at the same time.
// Kept here, like mergeMapBounded(), so that this package still loads with an
// older `@nestjs/websockets`.
const DEFAULT_MAX_CONCURRENT_MESSAGES = 1000;
const DEFAULT_MAX_WAITING_MESSAGES = 10000;
const DEFAULT_GRACE_PERIOD = 10000;
const MAX_TIMEOUT = 2_147_483_647;

type IoAdapterOptions = {
  /**
   * How many messages of one event a client may have handled at the same
   * time. Later ones wait for their turn. Set it to `Infinity` to lift the
   * limit.
   *
   * @default 1000
   */
  maxConcurrentMessages?: number;
  /**
   * How many messages of one event a client may have waiting for their turn.
   * socket.io cannot be told to stop reading from a client, so one that sends
   * more is disconnected. Set it to `Infinity` to lift the limit.
   *
   * @default 10000
   */
  maxWaitingMessages?: number;
  /**
   * When `true`, `close()` refuses new connections, ignores new messages from
   * connected clients, and waits up to `gracePeriod` milliseconds for in-flight
   * message handlers to finish and for pending replies to be sent, before it
   * closes the connections.
   *
   * @default false
   */
  gracefulShutdown?: boolean;
  /**
   * Maximum time in milliseconds to wait for in-flight message handlers and
   * pending replies during graceful shutdown.
   *
   * @default 10000
   */
  gracePeriod?: number;
};

/**
 * A limit that is missing, or that is not a number (e.g. NaN from
 * "Number(process.env.UNSET)"), gets its default: none of the checks on a
 * limit trips for NaN, so keeping it would turn the limit off. 0 and
 * Infinity are kept.
 */
function resolveLimit(value: number | undefined, defaultValue: number) {
  return value == null || isNaN(value) ? defaultValue : value;
}

// The paths of the servers attached to each HTTP server, as engine.io
// matches them
const attachedPaths = new WeakMap<object, string[]>();
// The HTTP server and path of each server attached to an HTTP server, to
// free the path when the server closes
const attachments = new WeakMap<Server, { httpServer: object; path: string }>();

/**
 * @publicApi
 */
export class IoAdapter extends AbstractWsAdapter {
  protected readonly logger = new Logger(IoAdapter.name);
  protected readonly maxConcurrentMessages: number;
  protected readonly maxWaitingMessages: number;
  protected readonly gracefulShutdown: boolean;
  protected readonly gracePeriod: number;
  private readonly disconnectMap = new WeakMap<Socket, Observable<any>>();
  private readonly closingServers = new WeakSet<Server>();
  // "engine.clients" is not enough here: it drops a connection that is closed
  // right after a reply, while its websocket may still be sending that reply
  private readonly trackedConnections = new Map<
    Socket['conn'],
    { server: Server; closed: Promise<void> }
  >();
  private readonly handlersInFlight$ = new BehaviorSubject(0);

  constructor(
    appOrHttpServer?: INestApplicationContext | object,
    options?: IoAdapterOptions,
  ) {
    super(appOrHttpServer);
    this.maxConcurrentMessages = resolveLimit(
      options?.maxConcurrentMessages,
      DEFAULT_MAX_CONCURRENT_MESSAGES,
    );
    this.maxWaitingMessages = resolveLimit(
      options?.maxWaitingMessages,
      DEFAULT_MAX_WAITING_MESSAGES,
    );
    this.gracefulShutdown = Boolean(options?.gracefulShutdown);
    const rawGracePeriod = resolveLimit(
      options?.gracePeriod,
      DEFAULT_GRACE_PERIOD,
    );
    this.gracePeriod = Math.min(Math.max(0, rawGracePeriod), MAX_TIMEOUT);
  }

  public create(
    port: number,
    options?: ServerOptions & { namespace?: string; server?: Server },
  ): Server | Namespace {
    if (!options) {
      return this.createIOServer(port);
    }
    const { namespace, server, ...opt } = options;
    return server && namespace && isFunction(server.of)
      ? server.of(namespace)
      : namespace
        ? this.createIOServer(port, opt).of(namespace)
        : this.createIOServer(port, opt);
  }

  /**
   * Creates the server of a gateway without a port in an application without
   * an HTTP server, such as a standalone microservice. It is not attached to
   * any port, but it can still broadcast, e.g. through an adapter shared with
   * other processes. It is created through `createIOServer()`, with
   * `undefined` for the port, so that a subclass can set it up as any other.
   */
  public createWithoutListener(
    options?: ServerOptions & { namespace?: string; server?: Server },
  ): Server | Namespace {
    if (!options) {
      return this.createIOServer(undefined);
    }
    const { namespace, server: _, ...opt } = options;
    const server = this.createIOServer(undefined, opt);
    return namespace ? server.of(namespace) : server;
  }

  /**
   * @param port `0` for the HTTP server of the application, if the adapter
   * has one, `undefined` for a server that is not attached to any port (see
   * `createWithoutListener()`)
   */
  public createIOServer(
    port: number | undefined,
    options?: Partial<ServerOptions>,
  ): Server;
  /**
   * Kept last so `Parameters` and the types of a mock continue to see the full
   * `ServerOptions`.
   */
  public createIOServer(
    port: number | undefined,
    options?: ServerOptions,
  ): Server;
  public createIOServer(
    port: number | undefined,
    options?: Partial<ServerOptions>,
  ): Server {
    const serverOptions =
      options && this.guardCors(this.guardAllowRequest(options));
    if (this.httpServer && port === 0) {
      const path = this.ensurePathDoesNotNest(this.httpServer, serverOptions);
      const server = new Server(this.httpServer, serverOptions);
      attachments.set(server, { httpServer: this.httpServer, path });
      return server;
    }
    return new Server(port, serverOptions);
  }

  /**
   * engine.io takes every request whose URL starts with its path, so the
   * servers of gateways on one HTTP server whose paths nest ("/ws" and
   * "/ws/admin", or none and "/socket.io") would both take a WebSocket
   * handshake for the inner path, and the second one throws on the socket the
   * first one has taken. Such gateways are refused here, when the application
   * starts.
   */
  private ensurePathDoesNotNest(
    httpServer: object,
    options: Partial<ServerOptions> | undefined,
  ) {
    // The prefix engine.io matches requests with
    const path =
      (options?.path ?? '/socket.io').replace(/\/$/, '') +
      (options?.addTrailingSlash !== false ? '/' : '');
    let paths = attachedPaths.get(httpServer);
    if (!paths) {
      paths = [];
      attachedPaths.set(httpServer, paths);
    }
    const nested = paths.find(
      other => other.startsWith(path) || path.startsWith(other),
    );
    if (nested !== undefined) {
      throw new Error(
        `A gateway on path "${path}" cannot share the HTTP server with a gateway on path "${nested}", as one path lies under the other. Use namespaces, or paths that do not nest (e.g. "/ws" and "/ws-admin").`,
      );
    }
    paths.push(path);
    return path;
  }

  private releasePath(server: Server) {
    const attachment = attachments.get(server);
    if (!attachment) {
      return;
    }
    attachments.delete(server);
    const paths = attachedPaths.get(attachment.httpServer);
    const index = paths?.indexOf(attachment.path) ?? -1;
    if (index !== -1) {
      paths!.splice(index, 1);
    }
  }

  /**
   * engine.io calls "allowRequest" while it handles the handshake of a client,
   * and catches nothing it throws, nor a promise it returns that rejects, so an
   * error in a gateway's check of what a client sent would end the process.
   * Here the error is logged and the client is refused as if "allowRequest"
   * had called back with "false".
   */
  protected guardAllowRequest(
    options: Partial<ServerOptions>,
  ): Partial<ServerOptions> {
    const { allowRequest } = options;
    if (!isFunction(allowRequest)) {
      return options;
    }
    const logger = this.logger;
    return {
      // A copy, so that the options passed in are left as they are
      ...options,
      // A function, so that the check gets the "this" engine.io calls it with
      allowRequest: function (
        this: unknown,
        req: Parameters<typeof allowRequest>[0],
        callback: Parameters<typeof allowRequest>[1],
      ) {
        // Only the first answer is passed on, unless engine.io throws on it
        let isSettled = false;
        // Once engine.io has thrown while it went on with an answer, what the
        // check throws is taken to be that error, or one put in its place
        let hasAnswerThrown = false;
        const settle: typeof callback = (message, success) => {
          if (isSettled) {
            return;
          }
          isSettled = true;
          try {
            callback(message, success);
          } catch (err) {
            hasAnswerThrown = true;
            // The check may then answer again, as it could without this guard
            isSettled = false;
            throw err;
          }
        };
        const refuse = (err: unknown) => {
          if (hasAnswerThrown) {
            throw err;
          }
          logger.error(err);
          settle(undefined, false);
        };
        let result: unknown;
        try {
          result = allowRequest.call(this, req, settle);
        } catch (err) {
          return refuse(err);
        }
        // Only a promise ends the process when it rejects unhandled. Any other
        // thenable is left alone, as a query may run again when "then" is called
        if (types.isPromise(result)) {
          result.catch(refuse);
        }
      },
    };
  }

  /**
   * engine.io and socket.io (for the client files it serves) run the "cors"
   * middleware with the gateway's options, and neither catches an error the
   * "origin" function throws, nor a promise it returns that rejects, so an
   * error in its check of the "Origin" header would end the process. Here the
   * error is logged and passed to the middleware as if "origin" had called
   * back with it, so engine.io refuses the request.
   */
  protected guardCors(options: Partial<ServerOptions>): Partial<ServerOptions> {
    const { cors } = options;
    if (!cors || isFunction(cors) || !isFunction(cors.origin)) {
      return options;
    }
    const { origin } = cors;
    const logger = this.logger;
    return {
      // Copies, so that the options passed in are left as they are
      ...options,
      cors: {
        ...cors,
        origin: function (
          this: unknown,
          requestOrigin: Parameters<typeof origin>[0],
          callback: Parameters<typeof origin>[1],
        ) {
          // Only the first answer is passed on, and an error thrown while the
          // middleware goes on with it is left as it is
          let isSettled = false;
          let hasAnswerThrown = false;
          const settle: typeof callback = (err, value) => {
            if (isSettled) {
              return;
            }
            isSettled = true;
            try {
              callback(err, value);
            } catch (error) {
              hasAnswerThrown = true;
              throw error;
            }
          };
          const refuse = (err: unknown) => {
            if (hasAnswerThrown) {
              throw err;
            }
            logger.error(err);
            settle(err instanceof Error ? err : new Error(String(err)));
          };
          let result: unknown;
          try {
            result = (origin as Function).call(this, requestOrigin, settle);
          } catch (err) {
            return refuse(err);
          }
          if (types.isPromise(result)) {
            result.catch(refuse);
          }
        },
      },
    };
  }

  public bindMessageHandlers(
    socket: Socket,
    handlers: MessageMappingProperties[],
    transform: (data: any) => Observable<any>,
  ) {
    let disconnect$ = this.disconnectMap.get(socket);
    if (!disconnect$) {
      disconnect$ = fromEvent(socket, DISCONNECT_EVENT).pipe(share(), first());
      this.disconnectMap.set(socket, disconnect$);
    }
    if (this.gracefulShutdown && !this.trackedConnections.has(socket.conn)) {
      this.trackConnection(socket.conn, socket.nsp.server);
    }

    handlers.forEach(({ message, callback, isAckHandledManually }) => {
      const source$ = fromEvent(socket, message).pipe(
        filter(() => !this.isServerClosing(socket)),
        // No Socket.IO client sends a message that refers to the same binary
        // value more than once, so the client is disconnected
        filter((payload: unknown) => {
          let isRepeated: boolean;
          try {
            isRepeated = hasRepeatedBinary(payload);
          } catch (err) {
            // E.g. a RangeError once a message has more objects than a Set
            // holds. A throw here would escape the stream and end the process
            this.logger.error(err);
            this.disconnectClient(
              socket,
              `Disconnecting a client whose "${String(message)}" message could not be checked`,
            );
            return false;
          }
          if (!isRepeated) {
            return true;
          }
          this.disconnectClient(
            socket,
            `Disconnecting a client whose "${String(message)}" message refers to the same binary data more than once`,
          );
          return false;
        }),
        // How many messages are pending at once is up to the client: engine.io
        // hands over a whole polling payload before any handler can settle,
        // and goes on reading while the messages wait for their turn.
        mergeMapBounded(
          (payload: any) => {
            const { data, ack } = this.mapPayload(payload);
            // defer turns a sync throw into an error notification and
            // catchError stops it from tearing down this event's stream, which
            // would silence that event for the client. A handler whose error
            // filter rethrows is an app bug, so the failure gets logged instead
            // of dropped silently.
            const handled$ = defer(() => transform(callback(data, ack))).pipe(
              filter((response: any) => !isNil(response)),
              map((response: any) => [response, ack, isAckHandledManually]),
              catchError(err => {
                this.logger.error(err);
                return EMPTY;
              }),
            );
            return this.gracefulShutdown
              ? this.countInFlight(handled$)
              : handled$;
          },
          this.maxConcurrentMessages,
          undefined,
          this.maxWaitingMessages,
          () => this.disconnectOverflowingClient(socket, message),
        ),
        takeUntil(disconnect$),
      );
      source$.subscribe(([response, ack, isAckHandledManually]) => {
        // socket.io's encoder walks the payload recursively, so a response
        // echoing a client-controlled payload nested deep enough overflows the
        // stack. A throw here escapes the subscriber, which RxJS rethrows
        // asynchronously, killing the process.
        try {
          if (response.event) {
            return socket.emit(response.event, response.data);
          }
          if (!isAckHandledManually && isFunction(ack)) {
            ack(response);
          }
        } catch (err) {
          this.logger.error(err);
        }
      });
    });
  }

  /**
   * Disconnects a client with more than "maxWaitingMessages" messages of one
   * event waiting. The whole connection is closed, not only the namespace,
   * which the client could join again at once. The "disconnect" event ends
   * the client's message streams, which drops the messages still waiting.
   */
  protected disconnectOverflowingClient(socket: Socket, message: unknown) {
    this.disconnectClient(
      socket,
      `Disconnecting a client with more than "maxWaitingMessages" (${this.maxWaitingMessages}) "${String(message)}" messages waiting to be handled`,
    );
  }

  private disconnectClient(socket: Socket, warning: string) {
    // Called from the client's message stream, where a throw would end the
    // process, e.g. from a disconnect hook
    try {
      if (!socket.connected) {
        return;
      }
      this.logger.warn(warning);
      socket.disconnect(true);
    } catch (err) {
      this.logger.error(err);
    }
  }

  public mapPayload(payload: unknown): { data: any; ack?: Function } {
    if (!Array.isArray(payload)) {
      if (isFunction(payload)) {
        return { data: undefined, ack: payload };
      }
      return { data: payload };
    }
    const lastElement = payload[payload.length - 1];
    const isAck = isFunction(lastElement);
    if (isAck) {
      const size = payload.length - 1;
      return {
        data: size === 1 ? payload[0] : payload.slice(0, size),
        ack: lastElement,
      };
    }
    return { data: payload };
  }

  public bindClientDisconnect(client: Socket, callback: Function) {
    client.once(DISCONNECT_EVENT, (reason: string) => callback(reason));
  }

  public closeClient(client: any) {
    if (this.isServerClosing(client)) {
      // The connection may still have replies to deliver for other namespaces,
      // and is closed along with the server. The socket only leaves its
      // namespace, so that it gets no broadcasts, as no connection hook has run
      // for it.
      client.nsp.sockets.delete(client.id);
      return;
    }
    super.closeClient(client);
  }

  public async close(server: Server): Promise<void> {
    if (this.gracefulShutdown && server.engine) {
      await this.drainServer(server);
    }
    if (server instanceof Server) {
      // A gateway created on the same HTTP server later may take the path
      this.releasePath(server);
    }
    if (server instanceof Server && !server.engine) {
      // Not attached to any port (see createWithoutListener()), and close()
      // would fail on the engine it does not have, so only the adapters of
      // its namespaces are closed, e.g. to disconnect from a shared store
      await Promise.allSettled(
        [...server._nsps.values()].map(namespace => namespace.adapter.close()),
      );
      return;
    }
    if (this.forceCloseConnections && server.httpServer === this.httpServer) {
      return;
    }

    return super.close(server);
  }

  private isServerClosing(socket: Socket): boolean {
    return this.gracefulShutdown && this.closingServers.has(socket.nsp.server);
  }

  private trackConnection(connection: Socket['conn'], server: Server) {
    const waitForClose = async () => {
      // A connection hook may have closed it already
      if (connection.readyState !== 'closed') {
        await firstValueFrom(fromEvent(connection, 'close'));
      }
      // A websocket sends what is queued before it closes
      const socket = connection.transport['socket'];
      if (socket && socket.readyState !== socket.CLOSED) {
        await firstValueFrom(fromEvent(socket, 'close'));
      }
    };
    const closed = waitForClose().then(() => {
      this.trackedConnections.delete(connection);
    });
    this.trackedConnections.set(connection, { server, closed });
  }

  private countInFlight<T>(handled$: Observable<T>): Observable<T> {
    this.handlersInFlight$.next(this.handlersInFlight$.value + 1);
    return handled$.pipe(
      finalize(() =>
        this.handlersInFlight$.next(this.handlersInFlight$.value - 1),
      ),
    );
  }

  private async drainServer(server: Server): Promise<void> {
    this.closingServers.add(server);
    // Polling clients may need a new HTTP connection for each request, so the
    // HTTP server keeps listening and only handshakes are refused
    server.engine.use((req: any, res: ServerResponse, next: () => void) => {
      if (req._query.sid) {
        return next();
      }
      res.writeHead(503);
      res.end();
    });

    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>(resolve => {
      graceTimer = setTimeout(() => resolve(true), this.gracePeriod);
    });
    const isTimedOut = await Promise.race([
      this.waitForReplies(server).then(() => false),
      timeout,
    ]);
    clearTimeout(graceTimer);
    if (isTimedOut) {
      this.logger.warn(
        `Graceful shutdown timed out after ${this.gracePeriod}ms; closing connections with active handlers or unsent replies.`,
      );
    }
  }

  /**
   * Waits for the clients of all closing servers and not only of this one, as
   * servers on different paths can share an HTTP server, which stops with the
   * first of them.
   */
  private async waitForReplies(server: Server): Promise<void> {
    await firstValueFrom(
      this.handlersInFlight$.pipe(filter(count => count === 0)),
    );
    const connections = [...this.trackedConnections].filter(([, tracked]) =>
      this.closingServers.has(tracked.server),
    );
    await Promise.all(
      connections.map(([connection]) => this.drainConnection(connection)),
    );
    if (this.forceCloseConnections) {
      // close() returns early then, and the HTTP server destroys the
      // connections, which could drop the last replies
      server.engine.close();
      await Promise.all(connections.map(([, tracked]) => tracked.closed));
    }
  }

  /**
   * An empty write buffer only means that the transport has got the packets.
   * They are sent once it is writable again, for polling with the next poll of
   * the client. Packets queued after that are not waited for, or steady
   * broadcasts would use up the grace period.
   */
  private async drainConnection(connection: Socket['conn']): Promise<void> {
    const { closed } = this.trackedConnections.get(connection)!;
    if (connection['writeBuffer'].length > 0) {
      await firstValueFrom(merge(fromEvent(connection, 'drain'), closed));
    }
    if (!connection.transport.writable) {
      await firstValueFrom(
        merge(
          fromEvent(connection.transport, 'ready'),
          fromEvent(connection, 'upgrade'),
          closed,
        ),
      );
    }
  }
}
