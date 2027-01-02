import { Logger, type Type } from '@nestjs/common';
import * as net from 'net';
import { EmptyError, fromEvent, lastValueFrom } from 'rxjs';
import { map, mergeWith, share, take, tap } from 'rxjs/operators';
import { ConnectionOptions, connect as tlsConnect, TLSSocket } from 'tls';
import {
  ECONNREFUSED,
  TCP_DEFAULT_HOST,
  TCP_DEFAULT_PORT,
} from '../constants.js';
import { TcpEvents, TcpEventsMap, TcpStatus } from '../events/tcp.events.js';
import { JsonSocket, TcpSocket } from '../helpers/index.js';
import {
  IncomingResponse,
  PacketId,
  ReadPacket,
  WritePacket,
} from '../interfaces/index.js';
import { TcpClientOptions } from '../interfaces/client-metadata.interface.js';
import { ClientProxy } from './client-proxy.js';

/**
 * @publicApi
 */
export class ClientTCP extends ClientProxy<TcpEvents, TcpStatus> {
  protected readonly logger = new Logger(ClientTCP.name);
  protected readonly port: number;
  protected readonly host: string;
  protected readonly socketClass: Type<TcpSocket>;
  protected readonly tlsOptions?: ConnectionOptions;
  protected readonly maxBufferSize?: number;
  protected readonly incompleteMessageTimeout?: number;
  protected readonly messageReceiveTimeout?: number;
  protected readonly maxSendBufferSize?: number;
  protected socket: TcpSocket | null = null;
  private readonly connectedSockets = new WeakSet<TcpSocket>();
  private readonly closedSockets = new WeakSet<TcpSocket>();
  protected connectionPromise: Promise<any> | null = null;
  protected pendingEventListeners: Array<{
    event: keyof TcpEvents;
    callback: TcpEvents[keyof TcpEvents];
  }> = [];

  constructor(options: Required<TcpClientOptions>['options']) {
    super();
    // Present but empty means the default as well (see "ServerTCP")
    this.port = this.getOptionsProp(options, 'port') ?? TCP_DEFAULT_PORT;
    this.host = this.getOptionsProp(options, 'host') || TCP_DEFAULT_HOST;
    this.socketClass =
      this.getOptionsProp(options, 'socketClass') ?? JsonSocket;
    this.tlsOptions = this.getOptionsProp(options, 'tlsOptions');
    this.maxBufferSize = this.getOptionsProp(options, 'maxBufferSize');
    this.incompleteMessageTimeout = this.getOptionsProp(
      options,
      'incompleteMessageTimeout',
    );
    this.messageReceiveTimeout = this.getOptionsProp(
      options,
      'messageReceiveTimeout',
    );
    this.maxSendBufferSize = this.getOptionsProp(options, 'maxSendBufferSize');

    this.initializeSerializer(options);
    this.initializeDeserializer(options);
  }

  public connect(): Promise<any> {
    if (this.connectionPromise) {
      return this.connectionPromise;
    }
    const socket = this.createSocket();
    this.socket = socket;
    this.registerConnectListener(socket);
    this.registerCloseListener(socket);
    this.registerErrorListener(socket);

    this.pendingEventListeners.forEach(({ event, callback }) =>
      socket.on(event, callback as any),
    );

    const connected$ = this.connect$(
      socket.netSocket,
      TcpEventsMap.ERROR,
      this.tlsOptions ? 'secureConnect' : TcpEventsMap.CONNECT,
    );
    // A socket closed before connecting (e.g., via `close()` during a TCP
    // connect or TLS handshake) may emit "close" without "error", which would
    // otherwise leave `connect()` pending forever.
    const source$ = connected$.pipe(
      mergeWith(
        fromEvent(socket.netSocket, TcpEventsMap.CLOSE).pipe(
          map(() => {
            throw new Error('Connection closed');
          }),
        ),
      ),
      take(1),
      tap(() => {
        this.connectedSockets.add(socket);
        // A socket replaced by a newer `connect()` call (`close()` followed by
        // `connect()` while it was still connecting) still finishes connecting,
        // so its listener must stay on it instead of `this.socket`.
        socket.on('message', (buffer: WritePacket & PacketId) =>
          this.handleResponse(buffer),
        );
      }),
      share(),
    );

    // For TLS connections, the connection is initiated when the socket is created
    if (!this.tlsOptions) {
      socket.connect(this.port, this.host);
    }
    this.connectionPromise = lastValueFrom(source$).catch(err => {
      if (err instanceof EmptyError) {
        return;
      }
      throw err;
    });

    return this.connectionPromise;
  }

  public async handleResponse(buffer: unknown): Promise<void> {
    let incomingResponse: IncomingResponse;
    try {
      incomingResponse = await this.deserializer.deserialize(buffer);
    } catch (error) {
      // Only the deserializer knows the id, so no request can be failed here.
      // Nobody awaits this listener, so a rejection would crash the process.
      this.logger.error(
        `Dropped a response that the deserializer failed on: ${error}`,
        (error as Error)?.stack,
      );
      return;
    }
    const { err, response, isDisposed, id } = incomingResponse;
    const callback = this.routingMap.get(id);
    if (!callback) {
      return undefined;
    }
    if (isDisposed || err) {
      return callback({
        err,
        response,
        isDisposed: true,
      });
    }
    callback({
      err,
      response,
    });
  }

  public createSocket(): TcpSocket {
    let socket: net.Socket | TLSSocket;
    /**
     * TLS enabled, "upgrade" the TCP Socket to TLS
     */
    if (this.tlsOptions) {
      socket = tlsConnect({
        ...this.tlsOptions,
        port: this.port,
        host: this.host,
      });
    } else {
      socket = new net.Socket();
    }
    // With Nagle's algorithm, a request sent while the server has yet to
    // acknowledge an earlier one waits for that acknowledgment, which a peer
    // with nothing to send may delay for 40ms and more
    socket.setNoDelay(true);
    // Pass the framing options only if socketClass is JsonSocket
    // For custom socket classes, users should handle them in their own implementation
    if (this.socketClass === JsonSocket) {
      return new this.socketClass(socket, {
        maxBufferSize: this.maxBufferSize,
        incompleteMessageTimeout: this.incompleteMessageTimeout,
        messageReceiveTimeout: this.messageReceiveTimeout,
        maxSendBufferSize: this.maxSendBufferSize,
        // Reading replies is what lets the server drain and read the queued
        // requests, so pausing reads here deadlocks both ends
        pauseOnBackpressure: false,
      });
    }
    return new this.socketClass(socket);
  }

  public close() {
    if (this.socket) {
      this.closedSockets.add(this.socket);
      // `end()` waits for a pending TCP connect or TLS handshake, which may
      // never finish and would otherwise still connect after `close()`
      if (!this.connectedSockets.has(this.socket)) {
        this.socket.netSocket.destroy();
      } else {
        this.socket.end();
      }
    }
    this.handleClose();
    this.pendingEventListeners = [];
  }

  public registerConnectListener(socket: TcpSocket) {
    socket.on(this.tlsOptions ? 'secureConnect' : TcpEventsMap.CONNECT, () => {
      if (this.isReplacedSocket(socket) || this.closedSockets.has(socket)) {
        return;
      }
      this._status$.next(TcpStatus.CONNECTED);
    });
  }

  public registerErrorListener(socket: TcpSocket) {
    socket.on(TcpEventsMap.ERROR, err => {
      // A retry can run between 'error' and 'close', even from a status
      // subscriber. It must not reuse the failed connection attempt.
      if (this.socket === socket && !this.connectedSockets.has(socket)) {
        this.connectionPromise = null;
      }
      if (err.code !== ECONNREFUSED) {
        this.handleError(err);
      } else if (!this.isReplacedSocket(socket)) {
        this._status$.next(TcpStatus.DISCONNECTED);
      }
    });
  }

  public registerCloseListener(socket: TcpSocket) {
    socket.on(TcpEventsMap.CLOSE, () => {
      if (this.isReplacedSocket(socket)) {
        return;
      }
      // A status subscriber can call connect() synchronously. It must not
      // get the resolved promise of the socket that just closed.
      this.handleClose();
      this._status$.next(TcpStatus.DISCONNECTED);
    });
  }

  /**
   * Whether a newer `connect()` call has replaced `socket` (e.g., `close()`
   * followed by `connect()` before it finished closing), so its late events
   * must not tear down or report on the newer connection.
   */
  private isReplacedSocket(socket: TcpSocket): boolean {
    return this.socket !== null && this.socket !== socket;
  }

  public handleError(err: any) {
    this.logger.error(err);
  }

  public handleClose() {
    this.socket = null;
    this.connectionPromise = null;

    if (this.routingMap.size > 0) {
      const err = new Error('Connection closed');
      const callbacks = [...this.routingMap.values()];
      this.routingMap.clear();

      for (const callback of callbacks) {
        try {
          callback({ err });
        } catch (callbackErr) {
          // A failing callback must not keep the remaining requests pending
          // nor prevent the connection from being closed.
          this.logger.error(callbackErr);
        }
      }
    }
  }

  public on<
    EventKey extends keyof TcpEvents = keyof TcpEvents,
    EventCallback extends TcpEvents[EventKey] = TcpEvents[EventKey],
  >(event: EventKey, callback: EventCallback) {
    // Kept until `close()`, so the sockets created later (e.g., after the
    // server dropped the connection) get it as well
    this.pendingEventListeners.push({ event, callback });
    if (this.socket) {
      this.socket.on(event, callback as any);
    }
  }

  public unwrap<T>(): T {
    if (!this.socket) {
      throw new Error(
        'Not initialized. Please call the "connect" method first.',
      );
    }
    return this.socket.netSocket as T;
  }

  protected publish(
    partialPacket: ReadPacket,
    callback: (packet: WritePacket) => any,
  ): () => void {
    let cleanup = () => {};
    try {
      const packet = this.assignPacketId(partialPacket);
      const serializedPacket = this.serializer.serialize(packet);

      this.routingMap.set(packet.id, callback);
      cleanup = () => this.routingMap.delete(packet.id);

      this.socket!.sendMessage(serializedPacket);

      return cleanup;
    } catch (err) {
      cleanup();
      callback({ err });
      return () => {};
    }
  }

  protected async dispatchEvent(packet: ReadPacket): Promise<any> {
    const pattern = this.normalizePattern(packet.pattern);
    const serializedPacket = this.serializer.serialize({
      ...packet,
      pattern,
    });
    const socket = this.socket!;
    // Read from the socket, as an overridden "createSocket()" can return one of
    // another class. Custom sockets may ignore the optional write callback.
    const socketClass = socket.constructor;
    if (socketClass !== JsonSocket) {
      return socket.sendMessage(serializedPacket);
    }
    return new Promise<void>((resolve, reject) => {
      socket.sendMessage(serializedPacket, err =>
        err ? reject(err) : resolve(),
      );
    });
  }
}
