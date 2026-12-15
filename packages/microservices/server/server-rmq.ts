/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
import { isObservable } from 'rxjs';
import { finalize, tap } from 'rxjs/operators';
import {
  BLOCKED_RMQ_MESSAGE,
  CONNECTION_FAILED_MESSAGE,
  CONSUMER_CANCELLED_RMQ_MESSAGE,
  DISCONNECTED_RMQ_MESSAGE,
  NO_MESSAGE_HANDLER,
  RMQ_SEPARATOR,
  RMQ_WILDCARD_ALL,
  RMQ_WILDCARD_SINGLE,
  RMQ_DEFAULT_IS_GLOBAL_PREFETCH_COUNT,
  RMQ_DEFAULT_MAX_MESSAGE_SIZE,
  RMQ_DEFAULT_NOACK,
  RMQ_DEFAULT_NO_ASSERT,
  RMQ_DEFAULT_PREFETCH_COUNT,
  RMQ_DEFAULT_QUEUE,
  RMQ_DEFAULT_QUEUE_OPTIONS,
  RMQ_DEFAULT_URL,
  RMQ_MAX_SHORT_STRING_LENGTH,
  RMQ_NO_EVENT_HANDLER,
  RMQ_NO_MESSAGE_HANDLER,
  UNBLOCKED_RMQ_MESSAGE,
} from '../constants.js';
import { RmqContext } from '../ctx-host/index.js';
import { Transport } from '../enums/index.js';
import { MaxPacketLengthExceededException } from '../errors/max-packet-length-exceeded.exception.js';
import { isInternalErrorReply } from '../exceptions/internal-error-reply.js';
import { RpcException } from '../exceptions/rpc-exception.js';
import { RmqEvents, RmqEventsMap, RmqStatus } from '../events/rmq.events.js';
import { RmqUrl } from '../external/rmq-url.interface.js';
import {
  MessageHandler,
  RmqOptions,
  TransportId,
} from '../interfaces/index.js';
import {
  IncomingRequest,
  OutgoingResponse,
  ReadPacket,
} from '../interfaces/packet.interface.js';
import { RmqRecordSerializer } from '../serializers/rmq-record.serializer.js';
import { Server } from './server.js';
import { toNumericOption } from '../utils/numeric-option.utils.js';
import {
  isFunction,
  isNil,
  isString,
  isUndefined,
} from '@nestjs/common/internal';

// To enable type safety for RMQ. This cant be uncommented by default
// because it would require the user to install the amqplib package even if they dont use RabbitMQ
// Otherwise, TypeScript would fail to compile the code.
//
// type AmqpConnectionManager =
//   import('amqp-connection-manager').AmqpConnectionManager;
// type ChannelWrapper = import('amqp-connection-manager').ChannelWrapper;
// type Message = import('amqplib').Message;
// type Channel = import('amqplib').Channel | import('amqplib').ConfirmChannel;

type AmqpConnectionManager = any;
type ChannelWrapper = any;
type Message = any;
type Channel = any;

const INFINITE_CONNECTION_ATTEMPTS = -1;

/**
 * @publicApi
 */
export class ServerRMQ extends Server<RmqEvents, RmqStatus> {
  public transportId: TransportId = Transport.RMQ;

  protected server: AmqpConnectionManager | null = null;
  protected channel: ChannelWrapper | null = null;
  protected consumer: { channel: Channel; consumerTag: string } | null = null;
  protected isClosing = false;
  private pendingClose: Promise<void> | null = null;
  private closeCount = 0;
  protected connectionAttempts = 0;
  protected readonly urls: string[] | RmqUrl[];
  protected readonly queue: string;
  protected readonly noAck: boolean;
  protected readonly maxMessageSize: number;
  protected readonly queueOptions: any;
  protected readonly wildcardHandlers = new Map<string, MessageHandler>();
  protected pendingEventListeners: Array<{
    event: keyof RmqEvents;
    callback: RmqEvents[keyof RmqEvents];
  }> = [];
  private readonly recordingChannels = new WeakSet<Channel>();
  private readonly publishSettlingChannels = new WeakSet<Channel>();
  private readonly settledMessages = new WeakSet<Message>();

  constructor(protected readonly options: Required<RmqOptions>['options']) {
    super();
    this.urls = this.getOptionsProp(this.options, 'urls') || [RMQ_DEFAULT_URL];
    this.queue =
      this.getOptionsProp(this.options, 'queue') || RMQ_DEFAULT_QUEUE;
    this.noAck = this.getOptionsProp(this.options, 'noAck', RMQ_DEFAULT_NOACK);
    const maxMessageSize = this.getOptionsProp(this.options, 'maxMessageSize');
    // A value that is not a number (such as NaN from an unset environment
    // variable) gets the default: no size compares greater than NaN
    this.maxMessageSize =
      maxMessageSize == null || isNaN(maxMessageSize)
        ? RMQ_DEFAULT_MAX_MESSAGE_SIZE
        : maxMessageSize;
    this.queueOptions =
      this.getOptionsProp(this.options, 'queueOptions') ||
      RMQ_DEFAULT_QUEUE_OPTIONS;

    this.initializeSerializer(options);
    this.initializeDeserializer(options);
  }

  public async listen(
    callback: (err?: unknown, ...optionalParams: unknown[]) => void,
  ): Promise<void> {
    try {
      await this.start(callback);
    } catch (err) {
      callback(err);
    }
  }

  public close(): Promise<void> {
    this.closeCount++;
    // A close() that overlaps another one waits for it: closing the
    // connection while the first one waits for its channel to close would
    // leave that close() pending for good
    this.pendingClose ??= this.closeChannelAndConnection().finally(() => {
      this.pendingClose = null;
    });
    return this.pendingClose;
  }

  private async closeChannelAndConnection(): Promise<void> {
    // A reconnection from here on must not set the channel up, and so
    // consume, again
    this.isClosing = true;
    try {
      // Without a consumer, no request or event can be in flight
      const consumer = this.consumer;
      if (consumer && this.getOptionsProp(this.options, 'gracefulShutdown')) {
        await this.stopReceivingMessages(consumer);
        await this.waitForHandlersInFlight(
          this.getOptionsProp(this.options, 'gracePeriod'),
        );
      }
      // The channel goes first, as amqplib settles its close on the broker's
      // reply, which never arrives once the connection is closed. The
      // connection is still closed when the channel close fails, otherwise
      // the connection manager keeps reconnecting after close() rejected.
      const results = [
        ...(await Promise.allSettled([this.channel?.close()])),
        ...(await Promise.allSettled([this.server?.close()])),
      ];
      const [failure, ...otherFailures] = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      otherFailures.forEach(({ reason }) => this.logger.error(reason));
      if (failure) {
        throw failure.reason;
      }
    } finally {
      this.consumer = null;
      this.pendingEventListeners = [];
    }
  }

  private async stopReceivingMessages(consumer: {
    channel: Channel;
    consumerTag: string;
  }) {
    try {
      await consumer.channel.cancel(consumer.consumerTag);
    } catch {
      // The channel is closed, so the server receives nothing either way.
    }
  }

  public async start(
    callback?: (err?: unknown, ...optionalParams: unknown[]) => void,
  ) {
    // Each start counts its own attempts towards "maxConnectionAttempts"
    this.connectionAttempts = 0;
    // The channel of an earlier start, closed since, must not stop this one
    // from setting up its own or be taken for a reconnect
    this.channel = null;
    this.consumer = null;
    this.isClosing = false;
    const closeCount = this.closeCount;
    const server = await this.createClient<AmqpConnectionManager>();
    // The connection manager starts connecting as soon as it is created, and
    // close() found nothing to close
    if (this.closeCount !== closeCount) {
      await server.close().catch(() => {});
      callback?.(new Error('Connection closed'));
      return;
    }
    this.server = server;
    let listenCallback = callback;
    const settleListenCallback = (...args: unknown[]) => {
      const cb = listenCallback;
      listenCallback = undefined;
      cb?.(...args);
    };
    this.server!.once(RmqEventsMap.CONNECT, () => {
      if (this.channel) {
        return;
      }
      this._status$.next(RmqStatus.CONNECTED);
      this.channel = this.server!.createChannel({
        json: false,
        setup: (channel: Channel) =>
          this.setupChannel(channel, settleListenCallback),
      });
      // The wrapper emits "error" when the setup throws, and an unhandled emit
      // crashes the process. A later error is only logged: the callback
      // settles once.
      this.channel.on(RmqEventsMap.ERROR, (err: unknown) => {
        this.logger.error(err);
        const cb = listenCallback;
        if (!cb) {
          return;
        }
        listenCallback = undefined;
        // Otherwise the wrapper re-runs the setup on every reconnect, and the
        // server would start consuming after "listen()" has failed.
        void this.close()
          .catch(closeErr => this.logger.error(closeErr))
          .then(() => cb(err));
      });
    });

    const maxConnectionAttempts = toNumericOption(
      this.getOptionsProp(
        this.options,
        'maxConnectionAttempts',
        INFINITE_CONNECTION_ATTEMPTS,
      ),
    );

    this.registerConnectListener();
    this.registerDisconnectListener();
    this.registerBlockedListener();
    this.registerUnblockedListener();
    this.pendingEventListeners.forEach(({ event, callback }) =>
      this.server!.on(event, callback),
    );
    this.pendingEventListeners = [];

    // "connectFailed" fires on every failed attempt, so count each one.
    const connectFailedEvent = 'connectFailed';
    this.server!.on(
      connectFailedEvent,
      async (error: Record<string, unknown>) => {
        this._status$.next(RmqStatus.DISCONNECTED);

        this.logger.error(CONNECTION_FAILED_MESSAGE);
        if (error?.err) {
          this.logger.error(error.err);
        }
        const isReconnecting = !!this.channel;
        if (
          maxConnectionAttempts === INFINITE_CONNECTION_ATTEMPTS ||
          isReconnecting
        ) {
          return;
        }
        if (++this.connectionAttempts === maxConnectionAttempts) {
          await this.close().catch(err => this.logger.error(err));
          settleListenCallback(
            error.err ?? new Error(CONNECTION_FAILED_MESSAGE),
          );
        }
      },
    );
  }

  public async createClient<T = any>(): Promise<T> {
    // amqp-connection-manager imports amqplib, so amqplib is checked first to
    // name the package that is actually missing.
    await this.loadPackage('amqplib', ServerRMQ.name, () => import('amqplib'));
    const rmqPackage = await this.loadPackage(
      'amqp-connection-manager',
      ServerRMQ.name,
      () => import('amqp-connection-manager'),
    );
    const socketOptions = this.getOptionsProp(this.options, 'socketOptions');
    return rmqPackage.connect(this.urls, {
      connectionOptions: socketOptions?.connectionOptions,
      heartbeatIntervalInSeconds: socketOptions?.heartbeatIntervalInSeconds,
      reconnectTimeInSeconds: socketOptions?.reconnectTimeInSeconds,
    }) as T;
  }

  private registerConnectListener() {
    this.server!.on(RmqEventsMap.CONNECT, (err: any) => {
      this._status$.next(RmqStatus.CONNECTED);
    });
  }

  private registerDisconnectListener() {
    this.server!.on(RmqEventsMap.DISCONNECT, (err: any) => {
      this._status$.next(RmqStatus.DISCONNECTED);
      this.logger.error(DISCONNECTED_RMQ_MESSAGE);
      this.logger.error(err);
    });
  }

  private registerBlockedListener() {
    this.server!.on(RmqEventsMap.BLOCKED, ({ reason }: { reason: string }) => {
      this._status$.next(RmqStatus.BLOCKED);
      this.logger.warn(BLOCKED_RMQ_MESSAGE(reason));
    });
  }

  private registerUnblockedListener() {
    this.server!.on(RmqEventsMap.UNBLOCKED, () => {
      this._status$.next(RmqStatus.UNBLOCKED);
      this.logger.log(UNBLOCKED_RMQ_MESSAGE);
    });
  }

  public async setupChannel(channel: Channel, callback: Function) {
    if (this.isClosing) {
      return;
    }
    this.settlePublishErrors(channel);
    const noAssert =
      this.getOptionsProp(this.options, 'noAssert') ??
      this.queueOptions.noAssert ??
      RMQ_DEFAULT_NO_ASSERT;

    let createdQueue: string;

    if (this.queue === RMQ_DEFAULT_QUEUE || !noAssert) {
      const { queue } = await channel.assertQueue(
        this.queue,
        this.queueOptions,
      );
      createdQueue = queue;
    } else {
      createdQueue = this.queue;
    }

    const isGlobalPrefetchCount = this.getOptionsProp(
      this.options,
      'isGlobalPrefetchCount',
      RMQ_DEFAULT_IS_GLOBAL_PREFETCH_COUNT,
    );
    const prefetchCount = this.getOptionsProp(
      this.options,
      'prefetchCount',
      RMQ_DEFAULT_PREFETCH_COUNT,
    );

    // Use queue name as exchange name if exchange is not provided and "wildcards" is set to true
    // or the exchange is a fanout one, which is where the client publishes in these cases
    const exchange = this.getOptionsProp(
      this.options,
      'exchange',
      this.options.queue,
    );
    if (
      this.options.exchange ||
      this.options.wildcards ||
      // Only with a name to declare, so that a fanout server that has none
      // still consumes its queue directly
      (this.options.exchangeType === 'fanout' && exchange)
    ) {
      const exchangeType = this.getOptionsProp(
        this.options,
        'exchangeType',
        'topic',
      );
      await channel.assertExchange(exchange, exchangeType, {
        durable: true,
        arguments: this.getOptionsProp(this.options, 'exchangeArguments', {}),
      });

      if (this.options.routingKey || this.options.exchangeType === 'fanout') {
        await channel.bindQueue(
          createdQueue,
          exchange,
          this.options.exchangeType === 'fanout' ? '' : this.options.routingKey,
        );
      }

      if (this.options.wildcards) {
        const routingKeys = Array.from(this.getHandlers().keys());
        await Promise.all(
          routingKeys.map(routingKey =>
            channel.bindQueue(createdQueue, exchange, routingKey),
          ),
        );

        // When "wildcards" is set to true,  we need to initialize wildcard handlers
        // otherwise we would not be able to associate the incoming messages with the handlers
        this.initializeWildcardHandlersIfExist();
      }
    }

    await channel.prefetch(prefetchCount, isGlobalPrefetchCount);
    // close() may have started while the channel was being set up
    if (this.isClosing) {
      return;
    }
    // The broker names the consumer when no "consumerTag" is configured
    const { consumerTag } = await channel.consume(
      createdQueue,
      (msg: Record<string, any> | null) =>
        this.handleMessage(msg!, channel).catch(err => this.handleError(err)),
      {
        noAck: this.noAck,
        consumerTag: this.getOptionsProp(
          this.options,
          'consumerTag',
          undefined,
        ),
      },
    );
    this.consumer = { channel, consumerTag };
    callback();
  }

  public async handleMessage(
    message: Record<string, any>,
    channel: any,
  ): Promise<void> {
    if (isNil(message)) {
      // amqplib calls the consumer with "null" once the broker has cancelled
      // it (e.g., its queue was deleted). The connection stays up, so nothing
      // else would set the channel up (and consume) again.
      this.logger.error(CONSUMER_CANCELLED_RMQ_MESSAGE);
      return this.setupChannel(channel, () => {});
    }
    const { content, properties, fields } = message;
    if (content.length > this.maxMessageSize) {
      return this.skipOversizedMessage(message, channel);
    }
    const rawMessage = this.parseMessageContent(content);
    let packet: ReadPacket;
    let pattern: string;
    try {
      packet = await this.deserializer.deserialize(rawMessage, properties);
      pattern = this.getPatternAsString(packet.pattern);
    } catch (err) {
      // No handler gets the message to settle it, so it would stay unacked
      // until the channel closes, and "prefetchCount" of them stop the consumer
      if (!this.noAck) {
        this.nackDelivery(message as Message, channel);
      }
      throw err;
    }

    // Where the routing key is checked, it is what the handler learns as the
    // pattern: under a wildcard handler, the body may name any pattern that
    // the same handler matches, not only the key the broker routed by
    const checkedRoutingKey = this.getCheckedRoutingKey(fields);
    const rmqContext = new RmqContext([
      message,
      channel,
      checkedRoutingKey ?? pattern,
    ]);
    if (!this.isPatternOfRoutingKey(pattern, fields)) {
      this.logger.warn(
        `Message dropped: its pattern does not name the handler of its routing key "${fields.routingKey}".`,
      );
      if (!this.noAck) {
        this.nackDelivery(message as Message, channel);
      }
      return;
    }
    if (isUndefined((packet as IncomingRequest).id)) {
      return this.handleEvent(pattern, packet, rmqContext);
    }
    const handler = this.getHandlerByPattern(pattern);

    if (!handler) {
      if (!this.noAck) {
        this.logger.warn(RMQ_NO_MESSAGE_HANDLER`${pattern}`);
        this.nackDelivery(rmqContext.getMessage() as Message, channel);
      }
      // The sender chooses the id, which this reply carries
      this.assertValidPacketId((packet as IncomingRequest).id);
      const status = 'error';
      const noHandlerPacket = {
        id: (packet as IncomingRequest).id,
        err: NO_MESSAGE_HANDLER,
        status,
      };
      await this.sendMessage(
        noHandlerPacket,
        properties.replyTo,
        properties.correlationId,
        rmqContext,
      );
      return;
    }
    const publish = <T>(data: T) =>
      this.sendMessage(
        data,
        properties.replyTo,
        properties.correlationId,
        rmqContext,
      );

    this.warnIfEventHandlerReplies(handler, pattern);
    const handle = this.nackOnInternalError(handler, rmqContext);
    return this.handleRequest(
      rmqContext,
      async () =>
        this.transformToObservable(await handle(packet.data, rmqContext)),
      publish,
    );
  }

  /**
   * Skips a message whose body is larger than "maxMessageSize" without
   * decoding it: JSON.parse() can take dozens of times the size of the text
   * in memory, and V8 ends the process, instead of throwing, once the heap is
   * exhausted. Neither amqplib nor the broker's default limit bounds the body
   * below that.
   */
  protected async skipOversizedMessage(
    message: Record<string, any>,
    channel: any,
  ): Promise<void> {
    const { content, properties } = message;
    const err = new MaxPacketLengthExceededException(content.length);
    this.logger.error(
      `Message skipped (queue "${this.queue}"): ${err.message}`,
    );
    if (!this.noAck) {
      // Requeued, it would be delivered again
      this.nackDelivery(message as Message, channel);
    }
    if (isNil(properties?.replyTo)) {
      return;
    }
    // The id and the pattern are in the body, so the sender of a request,
    // which waits for a reply, is answered through the properties alone
    await this.sendMessage(
      { id: properties.correlationId, err: err.message, status: 'error' },
      properties.replyTo,
      properties.correlationId,
      new RmqContext([message, channel, '']),
    );
  }

  public async handleEvent(
    pattern: string,
    packet: ReadPacket,
    context: RmqContext,
  ): Promise<any> {
    const handler = this.getHandlerByPattern(pattern);
    if (!handler && !this.noAck) {
      this.nackDelivery(
        context.getMessage() as Message,
        context.getChannelRef(),
      );
      return this.logger.warn(RMQ_NO_EVENT_HANDLER`${pattern}`);
    }
    return super.handleEvent(
      pattern,
      packet,
      context,
      handler && this.nackOnInternalError(handler, context),
    );
  }

  /**
   * With "nackOnInternalError", returns a handler that negatively
   * acknowledges the message when `handler` fails with an internal error: its
   * stream errors with the reply the exception filters answer an exception
   * other than an `RpcException` with, or it rejects with anything but an
   * `RpcException` (an exception filter that throws).
   *
   * A message settled twice closes its channel (PRECONDITION_FAILED), which
   * the channel wrapper only opens again on a reconnect, so the server would
   * stop consuming. The message is left as it is once `ack`, `nack` or
   * `reject` has been called with it on its channel, which is checked when
   * the handler's stream has been torn down, after its `finalize` callbacks.
   */
  private nackOnInternalError(
    handler: MessageHandler,
    context: RmqContext,
  ): MessageHandler {
    if (
      this.noAck ||
      !this.getOptionsProp(this.options, 'nackOnInternalError', false)
    ) {
      return handler;
    }
    const message = context.getMessage();
    // The channel the message was delivered on: the wrapper's current channel
    // may be another one since a reconnect
    const channel = context.getChannelRef();
    this.recordSettlements(channel);
    const nack = () => this.nackDelivery(message, channel);
    return (async (data: unknown, ctx?: unknown) => {
      let resultOrStream: unknown;
      try {
        resultOrStream = await handler(data, ctx);
      } catch (err) {
        if (!(err instanceof RpcException)) {
          nack();
        }
        throw err;
      }
      if (!isObservable(resultOrStream)) {
        return resultOrStream;
      }
      let isInternalError = false;
      return resultOrStream.pipe(
        tap({ error: err => (isInternalError = isInternalErrorReply(err)) }),
        finalize(() => isInternalError && nack()),
      );
    }) as MessageHandler;
  }

  /**
   * Negatively acknowledges a delivery on the channel it was consumed from.
   * The wrapper's current channel (`this.channel`) may be another one since
   * a reconnect, and nacking there with this delivery tag closes that channel
   * (PRECONDITION_FAILED).
   */
  private nackDelivery(message: Message, channel: Channel) {
    if (this.settledMessages.has(message)) {
      return;
    }
    try {
      channel.nack(message, false, false);
      this.settledMessages.add(message);
    } catch (err) {
      // The channel has closed, and the broker delivers the message again
      this.logger.error(err);
    }
  }

  /**
   * Makes a publish that amqplib throws on fail through its confirm callback,
   * once per channel. A reply is published with the options of the RmqRecord
   * the handler returned, which can hold data amqplib cannot encode (taken
   * from the request, for one). amqplib throws before it writes anything or
   * keeps the callback, while the channel wrapper already holds the reply as
   * unconfirmed and only reports the throw as an "error" event: the publish
   * would never settle, and the reply and its request would stay in memory.
   */
  private settlePublishErrors(channel: Channel) {
    if (this.publishSettlingChannels.has(channel)) {
      return;
    }
    this.publishSettlingChannels.add(channel);
    for (const method of ['publish', 'sendToQueue']) {
      const send = channel[method];
      if (!isFunction(send)) {
        continue;
      }
      channel[method] = function (...args: unknown[]) {
        const confirm = args[args.length - 1];
        try {
          return send.apply(this, args);
        } catch (err) {
          if (!isFunction(confirm)) {
            throw err;
          }
          confirm(err);
          return true;
        }
      };
    }
  }

  /**
   * Makes `ack`, `nack` and `reject` of `channel` record the message they
   * settle, once per channel.
   */
  private recordSettlements(channel: Channel) {
    if (this.recordingChannels.has(channel)) {
      return;
    }
    this.recordingChannels.add(channel);
    const settledMessages = this.settledMessages;
    for (const method of ['ack', 'nack', 'reject']) {
      const settle = channel[method];
      channel[method] = function (message: Message, ...args: unknown[]) {
        const result = settle.call(this, message, ...args);
        settledMessages.add(message);
        return result;
      };
    }
  }

  public sendMessage<T = any>(
    message: T,
    replyTo: any,
    correlationId: string,
    context: RmqContext,
  ): Promise<unknown> {
    // Both come from the request. amqplib decodes invalid UTF-8 in them to
    // longer strings than it can encode again, and once it throws on one, the
    // channel wrapper never settles the publish nor releases the reply.
    const isTooLong = (value: unknown) =>
      isString(value) && Buffer.byteLength(value) > RMQ_MAX_SHORT_STRING_LENGTH;
    if (isTooLong(replyTo) || isTooLong(correlationId)) {
      this.logger.error(
        `Dropped a reply whose "replyTo" or "correlationId" is longer than ${RMQ_MAX_SHORT_STRING_LENGTH} bytes.`,
      );
      return Promise.resolve();
    }
    const outgoingResponse = this.serializer.serialize(
      message as unknown as OutgoingResponse,
    );
    const options = outgoingResponse.options;
    delete outgoingResponse.options;
    // amqplib sends the expiration as text, and RabbitMQ closes the channel
    // on one that is not a whole number of milliseconds ("-1", "1e+21"),
    // which fails every reply and request in flight on it
    if (
      !isNil(options?.expiration) &&
      !/^\d+$/.test(String(options.expiration))
    ) {
      return Promise.reject(
        new Error(
          'The "expiration" of the reply is not a whole number of milliseconds',
        ),
      );
    }

    const buffer = Buffer.from(JSON.stringify(outgoingResponse));
    // RabbitMQ closes the channel on a message above its "max_message_size"
    // (16 MiB by default since 4.0), which fails every reply and request in
    // flight on it, so a reply above the limit of the messages this server
    // reads fails on its own instead
    if (buffer.length > this.maxMessageSize) {
      return Promise.reject(
        new MaxPacketLengthExceededException(buffer.length),
      );
    }
    const sendOptions = { ...options, correlationId };

    return this.channel!.sendToQueue(replyTo, buffer, sendOptions);
  }

  public unwrap<T>(): T {
    if (!this.server) {
      throw new Error(
        'Not initialized. Please call the "listen"/"startAllMicroservices" method before accessing the server.',
      );
    }
    return this.server as T;
  }

  public on<
    EventKey extends keyof RmqEvents = keyof RmqEvents,
    EventCallback extends RmqEvents[EventKey] = RmqEvents[EventKey],
  >(event: EventKey, callback: EventCallback) {
    if (this.server) {
      this.server.addListener(event, callback);
    } else {
      this.pendingEventListeners.push({ event, callback });
    }
  }

  public getHandlerByPattern(pattern: string): MessageHandler | null {
    if (!this.options.wildcards) {
      return super.getHandlerByPattern(pattern);
    }

    // Search for non-wildcard handler first
    const handler = super.getHandlerByPattern(pattern);
    if (handler) {
      return handler;
    }

    // Search for wildcard handler
    if (this.wildcardHandlers.size === 0) {
      return null;
    }
    for (const [wildcardPattern, handler] of this.wildcardHandlers) {
      if (this.matchRmqPattern(wildcardPattern, pattern)) {
        return handler;
      }
    }
    return null;
  }

  /**
   * With "wildcards", the queue is bound to the service's exchange once per
   * handler pattern, so the broker routes a message published there by its
   * routing key, which is what its topic permissions are checked against,
   * and ClientRMQ sets that key to the pattern. The handler is picked by the
   * pattern in the body, so this checks that it is the handler of the routing
   * key as well. A message published to the queue itself, through another
   * exchange, or through the binding of the "routingKey" option is not
   * checked.
   */
  protected isPatternOfRoutingKey(
    pattern: string,
    fields: Record<string, any> | undefined,
  ): boolean {
    const routingKey = this.getCheckedRoutingKey(fields);
    if (isUndefined(routingKey)) {
      return true;
    }
    return (
      this.getHandlerByPattern(pattern) ===
      this.getHandlerByRoutingKey(routingKey)
    );
  }

  /**
   * Returns the routing key of a delivery that "isPatternOfRoutingKey()"
   * checks, or undefined for one it lets through unchecked.
   */
  private getCheckedRoutingKey(
    fields: Record<string, any> | undefined,
  ): string | undefined {
    if (
      !this.options.wildcards ||
      !fields?.exchange ||
      !isString(fields.routingKey)
    ) {
      return undefined;
    }
    const exchange = this.getOptionsProp(
      this.options,
      'exchange',
      this.options.queue,
    );
    const exchangeType = this.getOptionsProp(
      this.options,
      'exchangeType',
      'topic',
    );
    if (
      fields.exchange !== exchange ||
      (exchangeType !== 'topic' && exchangeType !== 'direct')
    ) {
      return undefined;
    }
    const { routingKey } = this.options;
    if (routingKey && this.matchRmqPattern(routingKey, fields.routingKey)) {
      return undefined;
    }
    return fields.routingKey;
  }

  /**
   * Returns the handler of a routing key, read as the broker routed it: as
   * JSON, '"admin.purge"' would name the handler of "admin.purge". ClientRMQ
   * sends an object pattern as the normalized JSON its handler is stored by.
   */
  private getHandlerByRoutingKey(routingKey: string): MessageHandler | null {
    const handler = this.messageHandlers.get(routingKey);
    if (handler) {
      return handler;
    }
    for (const [wildcardPattern, wildcardHandler] of this.wildcardHandlers) {
      if (this.matchRmqPattern(wildcardPattern, routingKey)) {
        return wildcardHandler;
      }
    }
    return null;
  }

  protected initializeSerializer(options: RmqOptions['options']) {
    this.serializer = options?.serializer ?? new RmqRecordSerializer();
  }

  private parseMessageContent(content: Buffer) {
    try {
      return JSON.parse(content.toString());
    } catch {
      return content.toString();
    }
  }

  protected initializeWildcardHandlersIfExist() {
    if (this.wildcardHandlers.size !== 0) {
      return;
    }
    const handlers = this.getHandlers();

    handlers.forEach((handler, pattern) => {
      if (typeof pattern !== 'string') {
        return;
      }

      if (
        pattern.includes(RMQ_WILDCARD_ALL) ||
        pattern.includes(RMQ_WILDCARD_SINGLE)
      ) {
        this.wildcardHandlers.set(pattern, handler);
      }
    });
  }

  private matchRmqPattern(pattern: string, routingKey: string): boolean {
    // The key comes from the body of the message, as long as its sender
    // likes, and matching costs a pass per segment. A routing key is an AMQP
    // short string, so the broker routes no longer one (more characters are
    // more bytes too).
    if (routingKey && routingKey.length > RMQ_MAX_SHORT_STRING_LENGTH) {
      return false;
    }
    // The broker splits an empty key into no words at all, so "#" and "#.#"
    // match it
    const patternSegments = pattern ? pattern.split(RMQ_SEPARATOR) : [];
    const routingKeySegments = routingKey
      ? routingKey.split(RMQ_SEPARATOR)
      : [];
    const routingKeySegmentsLength = routingKeySegments.length;

    // matched[j] is true when the pattern segments read so far match
    // the first j segments of the routing key
    let matched = [true, ...routingKeySegments.map(() => false)];

    for (const currentPattern of patternSegments) {
      const isWildcardAll = currentPattern === RMQ_WILDCARD_ALL;
      const next = [isWildcardAll && matched[0]];

      for (let j = 1; j <= routingKeySegmentsLength; j++) {
        if (isWildcardAll) {
          // "#" matches zero segments (matched[j]) or one more (next[j - 1])
          next[j] = matched[j] || next[j - 1];
          continue;
        }
        next[j] =
          matched[j - 1] &&
          (currentPattern === RMQ_WILDCARD_SINGLE ||
            currentPattern === routingKeySegments[j - 1]);
      }
      if (!next.includes(true)) {
        return false;
      }
      matched = next;
    }
    return matched[routingKeySegmentsLength];
  }
}
