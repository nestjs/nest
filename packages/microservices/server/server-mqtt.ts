import {
  CONNECTION_FAILED_MESSAGE,
  MQTT_DEFAULT_MAX_MESSAGE_SIZE,
  MQTT_DEFAULT_URL,
  MQTT_MAX_TOPIC_LENGTH,
  MQTT_SEPARATOR,
  MQTT_WILDCARD_ALL,
  MQTT_WILDCARD_SINGLE,
  NO_MESSAGE_HANDLER,
} from '../constants.js';
import { MqttContext } from '../ctx-host/mqtt.context.js';
import { Transport } from '../enums/index.js';
import { MaxPacketLengthExceededException } from '../errors/max-packet-length-exceeded.exception.js';
import { MaxMqttTopicLengthExceededException } from '../errors/max-mqtt-topic-length-exceeded.exception.js';
import {
  MqttEvents,
  MqttEventsMap,
  MqttStatus,
} from '../events/mqtt.events.js';
import {
  IncomingRequest,
  MessageHandler,
  PacketId,
  ReadPacket,
} from '../interfaces/index.js';
import {
  MqttOptions,
  TransportId,
} from '../interfaces/microservice-configuration.interface.js';
import { MqttRecord } from '../record-builders/mqtt.record-builder.js';
import { MqttRecordSerializer } from '../serializers/mqtt-record.serializer.js';
import { Server } from './server.js';
import { isObject, isString, isUndefined } from '@nestjs/common/internal';

const INFINITE_CONNECTION_ATTEMPTS = -1;
// In bytes, for an MQTT 5 string or binary property
const MQTT_MAX_PROPERTY_LENGTH = 65535;

// To enable type safety for MQTT. This cant be uncommented by default
// because it would require the user to install the mqtt package even if they dont use MQTT
// Otherwise, TypeScript would fail to compile the code.
//
// type MqttClient = import('mqtt').MqttClient;
type MqttClient = any;

/**
 * @publicApi
 */
export class ServerMqtt extends Server<MqttEvents, MqttStatus> {
  public transportId: TransportId = Transport.MQTT;
  protected readonly url: string;
  protected readonly maxMessageSize: number;
  protected mqttClient: MqttClient;
  private closeCount = 0;
  protected connectionAttempts = 0;
  protected hasConnected = false;
  protected pendingEventListeners: Array<{
    event: keyof MqttEvents;
    callback: MqttEvents[keyof MqttEvents];
  }> = [];

  constructor(private readonly options: Required<MqttOptions>['options']) {
    super();
    this.url = this.getOptionsProp(options, 'url', MQTT_DEFAULT_URL);
    const maxMessageSize = this.getOptionsProp(this.options, 'maxMessageSize');
    // A value that is not a number (such as NaN from an unset environment
    // variable) gets the default: no size compares greater than NaN
    this.maxMessageSize =
      maxMessageSize == null || isNaN(maxMessageSize)
        ? MQTT_DEFAULT_MAX_MESSAGE_SIZE
        : maxMessageSize;

    this.initializeSerializer(options);
    this.initializeDeserializer(options);
  }

  public async listen(
    callback: (err?: unknown, ...optionalParams: unknown[]) => void,
  ) {
    const closeCount = this.closeCount;
    try {
      // Re-arm the attempts limit so that a restarted server gets a fresh
      // startup window.
      this.connectionAttempts = 0;
      this.hasConnected = false;

      const mqttClient = await this.createMqttClient();
      if (this.closeCount !== closeCount) {
        await mqttClient.endAsync().catch(() => {});
        callback(new Error('Connection closed'));
        return;
      }
      this.mqttClient = mqttClient;
      this.start(callback);
    } catch (err) {
      callback(err);
    }
  }

  public start(
    callback: (err?: unknown, ...optionalParams: unknown[]) => void,
  ) {
    // The bootstrap callback must settle exactly once, no matter whether the
    // connection succeeds or the attempts limit is exhausted first.
    let listenCallback:
      ((err?: unknown, ...optionalParams: unknown[]) => void) | undefined =
      callback;
    const settleListenCallback = (err?: unknown) => {
      const cb = listenCallback;
      listenCallback = undefined;
      isUndefined(err) ? cb?.() : cb?.(err);
    };

    this.registerErrorListener(this.mqttClient, settleListenCallback);
    this.registerReconnectListener(this.mqttClient);
    this.registerDisconnectListener(this.mqttClient);
    this.registerCloseListener(this.mqttClient);
    this.registerConnectListener(this.mqttClient);

    this.pendingEventListeners.forEach(({ event, callback }) =>
      this.mqttClient.on(event, callback),
    );
    this.pendingEventListeners = [];
    this.bindEvents(this.mqttClient);

    this.mqttClient.once(MqttEventsMap.CONNECT, () => settleListenCallback());
  }

  public bindEvents(mqttClient: MqttClient) {
    mqttClient.on('message', this.getMessageHandler(mqttClient).bind(this));

    const registeredPatterns = [...this.messageHandlers.keys()];
    registeredPatterns.forEach(pattern => {
      const handler = this.messageHandlers.get(pattern)!;
      const { extras } = handler;

      const globalSubscribeOptions = this.getOptionsProp(
        this.options,
        'subscribeOptions',
      );
      const subscribeOptions =
        extras?.qos !== undefined
          ? { ...globalSubscribeOptions, qos: extras.qos }
          : globalSubscribeOptions;

      mqttClient.subscribe(
        this.getSubscriptionTopic(pattern, handler),
        subscribeOptions,
      );
    });
  }

  public async close() {
    this.closeCount++;
    // Reset first, so that the status update of the client being closed is not
    // taken for the connection that gave up, and a listener registered right
    // after close() waits for the next listen() instead of attaching to it
    const mqttClient = this.mqttClient;
    this.mqttClient = null;
    this.pendingEventListeners = [];
    let graceDeadline: number | undefined;
    if (mqttClient && this.getOptionsProp(this.options, 'gracefulShutdown')) {
      // Both waits share one deadline, so that "close()" ends within the
      // grace period (e.g. sized to fit a termination window)
      const gracePeriod = this.normalizeGracePeriod(
        this.getOptionsProp(this.options, 'gracePeriod'),
      );
      graceDeadline = Date.now() + gracePeriod;
      await this.stopReceivingMessages(mqttClient, gracePeriod);
      const remaining = graceDeadline - Date.now();
      if (remaining > 0) {
        await this.waitForHandlersInFlight(remaining);
      }
    }
    // Awaited, so that a close() the caller awaits really has the connection
    // closed, as with the other transports: mqtt closes it on a later tick and
    // the broker still delivers to it until then. mqtt stops reconnecting,
    // then waits for the broker to acknowledge the packets in flight (e.g. a
    // QoS 1 reply). Without a connection that never happens.
    await mqttClient?.endAsync(
      !mqttClient.connected ||
        (graceDeadline !== undefined && graceDeadline <= Date.now()),
    );
  }

  private async stopReceivingMessages(mqttClient: MqttClient, timeout: number) {
    // On a reconnect, mqtt subscribes again to every topic it has not
    // unsubscribed from. Turned off, as the client is discarded after close().
    mqttClient.options.resubscribe = false;
    const topics = [...this.messageHandlers].map(([pattern, handler]) =>
      this.getSubscriptionTopic(pattern, handler),
    );
    // While disconnected, mqtt would keep the packet for the next connection,
    // which end() would then wait for. That connection does not resubscribe.
    if (topics.length === 0 || !mqttClient.connected) {
      return;
    }
    // The unsubscribe ends with a round trip to the server, which a client
    // that is reconnecting may not complete, so it is not waited for longer
    // than "timeout".
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<void>(resolve => {
      timer = setTimeout(resolve, timeout);
    });
    await Promise.race([
      mqttClient.unsubscribeAsync(topics).catch(() => {
        // The connection was lost before the broker answered. The next one does
        // not resubscribe either.
      }),
      timedOut,
    ]);
    clearTimeout(timer);
  }

  private getSubscriptionTopic(pattern: string, handler: MessageHandler) {
    return handler.isEventHandler ? pattern : this.getRequestPattern(pattern);
  }

  public async createMqttClient(): Promise<MqttClient> {
    const mqttPackage = await this.loadPackage(
      'mqtt',
      ServerMqtt.name,
      () => import('mqtt'),
    );
    // mqtt stops reconnecting for good once the broker refuses a connection
    // (CONNACK error), which would leave the server disconnected. Retry as
    // after any other failed attempt, unless told otherwise.
    return mqttPackage.connect(this.url, {
      reconnectOnConnackError: true,
      ...this.options,
    } as any);
  }

  public getMessageHandler(pub: MqttClient) {
    return async (
      channel: string,
      buffer: Buffer,
      originalPacket?: Record<string, any>,
    ) =>
      this.handleMessage(channel, buffer, pub, originalPacket).catch(err =>
        this.handleError(err),
      );
  }

  public async handleMessage(
    channel: string,
    buffer: Buffer,
    pub: MqttClient,
    originalPacket?: Record<string, any>,
  ): Promise<any> {
    if (buffer.length > this.maxMessageSize) {
      // Decoding it could exhaust the heap, which ends the process. The id is
      // inside the message, so a request cannot be answered either.
      throw new MaxPacketLengthExceededException(buffer.length);
    }
    const rawPacket = this.parseMessage(buffer.toString());
    if (this.isOwnReply(channel, rawPacket)) {
      return;
    }
    const packet = await this.deserializer.deserialize(rawPacket, { channel });
    const mqttContext = new MqttContext([channel, originalPacket!]);
    if (isUndefined((packet as IncomingRequest).id)) {
      return this.handleEvent(channel, packet, mqttContext);
    }
    this.assertValidPacketId((packet as IncomingRequest).id);
    const publish = this.getPublisher(
      pub,
      mqttContext,
      (packet as IncomingRequest).id,
    );
    const handler = this.getHandlerByPattern(channel);

    if (!handler) {
      const status = 'error';
      const noHandlerPacket = {
        id: (packet as IncomingRequest).id,
        status,
        err: NO_MESSAGE_HANDLER,
      };
      return publish(noHandlerPacket);
    }
    this.warnIfEventHandlerReplies(handler, channel);
    return this.handleRequest(
      mqttContext,
      async () =>
        this.transformToObservable(await handler(packet.data, mqttContext)),
      publish,
    );
  }

  /**
   * A filter that ends in "#" also matches the topic this server replies on
   * ("orders/1/reply"), so the broker hands the server its own replies. Those
   * are skipped unless a handler's filter targets reply topics.
   */
  private isOwnReply(topic: string, packet: Record<string, any>) {
    const replySuffix = this.getReplyPattern('');
    return (
      topic.endsWith(replySuffix) &&
      !isUndefined(packet?.id) &&
      isUndefined(packet?.pattern) &&
      ![...this.messageHandlers.keys()].some(key => {
        const filter = this.removeHandlerKeySharedPrefix(key);
        return (
          filter.endsWith(replySuffix) && this.matchMqttPattern(filter, topic)
        );
      })
    );
  }

  public getPublisher(
    client: MqttClient,
    context: MqttContext,
    id: string,
  ): any {
    const replyTopic = this.getReplyPattern(context.getTopic());
    // Checked before the handler runs, as none of its replies could be sent
    this.assertTopicLength(replyTopic);

    return (response: any): Promise<void> => {
      Object.assign(response, { id });

      const options =
        response.response instanceof MqttRecord
          ? response.response.options
          : {};
      this.assertPropertyLengths(options);

      const outgoingResponse: string | Buffer =
        this.serializer.serialize(response);

      // Settles once mqtt.js has sent the reply (for QoS 1 and 2, once the
      // broker has acknowledged it), so that the replies a handler streams
      // are handed over one at a time rather than all held in memory at once
      return new Promise((resolve, reject) =>
        client.publish(replyTopic, outgoingResponse, options, (err: unknown) =>
          err ? reject(err) : resolve(),
        ),
      );
    };
  }

  public parseMessage(content: any): ReadPacket & PacketId {
    try {
      return JSON.parse(content);
    } catch (e) {
      return content;
    }
  }

  public matchMqttPattern(pattern: string, topic: string) {
    // MQTT 3.1.1 section 4.7.2 excludes $ topics from leading wildcards.
    if (
      topic.startsWith('$') &&
      (pattern[0] === MQTT_WILDCARD_ALL || pattern[0] === MQTT_WILDCARD_SINGLE)
    ) {
      return false;
    }
    const patternSegments = pattern.split(MQTT_SEPARATOR);
    const topicSegments = topic.split(MQTT_SEPARATOR);

    const patternSegmentsLength = patternSegments.length;
    const topicSegmentsLength = topicSegments.length;
    const lastIndex = patternSegmentsLength - 1;

    for (let i = 0; i < patternSegmentsLength; i++) {
      const currentPattern = patternSegments[i];
      const patternChar = currentPattern[0];
      const currentTopic = topicSegments[i];

      if (isUndefined(currentTopic) && currentPattern !== MQTT_WILDCARD_ALL) {
        return false;
      }
      if (patternChar === MQTT_WILDCARD_ALL) {
        return i === lastIndex;
      }
      if (
        patternChar !== MQTT_WILDCARD_SINGLE &&
        currentPattern !== currentTopic
      ) {
        return false;
      }
    }
    return patternSegmentsLength === topicSegmentsLength;
  }

  public getHandlerByPattern(pattern: string): MessageHandler | null {
    // The topic is matched as the broker delivered it, which is what its ACLs
    // checked: decoded as JSON, '"admin/reset"' would reach the handler of
    // "admin/reset", and an object topic with a duplicate key the handler of
    // its last value. The server subscribes to the topic of an object pattern
    // as written by the client (keys sorted, no spaces), so that is the one
    // spelling that reaches its handler.
    if (this.messageHandlers.has(pattern)) {
      return this.messageHandlers.get(pattern) || null;
    }

    // Wildcard filters are matched against the topic itself as well
    for (const [key, value] of this.messageHandlers) {
      const keyWithoutSharedPrefix = this.removeHandlerKeySharedPrefix(key);
      if (this.matchMqttPattern(keyWithoutSharedPrefix, pattern)) {
        return value;
      }
    }
    return null;
  }

  public removeHandlerKeySharedPrefix(handlerKey: string) {
    return handlerKey && handlerKey.startsWith('$share/')
      ? handlerKey.split('/').slice(2).join('/')
      : handlerKey;
  }

  public getRequestPattern(pattern: string): string {
    return pattern;
  }

  public getReplyPattern(pattern: string): string {
    return `${pattern}/reply`;
  }

  /**
   * A topic's length is encoded in two bytes, and "/reply" can take a topic
   * the broker delivered past it. mqtt.js only fails on a longer topic once it
   * has written the start of the packet, so the broker would read the packets
   * sent after it as the rest of that packet.
   */
  /**
   * mqtt-packet writes the length of an MQTT 5 string or binary property in
   * two bytes without checking it, so a longer one corrupts the packet (it
   * throws after writing part of it), and mqtt.js resends a stored QoS 1 or
   * 2 packet on every reconnect. The values of a reply record can come from
   * the request, so such a reply fails instead of being published.
   */
  private assertPropertyLengths(options: Record<string, any> | undefined) {
    const properties = options?.properties;
    if (this.options?.protocolVersion !== 5 || !isObject(properties)) {
      return;
    }
    const { contentType, responseTopic, correlationData, userProperties } =
      properties as Record<string, any>;
    const values: unknown[] = [contentType, responseTopic, correlationData];
    if (isObject(userProperties)) {
      for (const name of Object.getOwnPropertyNames(userProperties)) {
        const value = (userProperties as Record<string, unknown>)[name];
        values.push(name, ...(Array.isArray(value) ? value : [value]));
      }
    }
    const isTooLong = (value: unknown) =>
      (isString(value)
        ? Buffer.byteLength(value)
        : Buffer.isBuffer(value)
          ? value.length
          : 0) > MQTT_MAX_PROPERTY_LENGTH;
    if (values.some(isTooLong)) {
      throw new Error(
        `A property of the reply is longer than ${MQTT_MAX_PROPERTY_LENGTH} bytes, which MQTT cannot encode`,
      );
    }
  }

  protected assertTopicLength(topic: string) {
    const length = Buffer.byteLength(topic);
    if (length > MQTT_MAX_TOPIC_LENGTH) {
      throw new MaxMqttTopicLengthExceededException(
        length,
        MQTT_MAX_TOPIC_LENGTH,
      );
    }
  }

  public registerErrorListener(
    client: MqttClient,
    callback?: (err?: unknown, ...optionalParams: unknown[]) => void,
  ) {
    client.on(MqttEventsMap.ERROR, (err: unknown) => {
      this.logger.error(err);

      const maxConnectionAttempts = this.getOptionsProp(
        this.options,
        'maxConnectionAttempts',
        INFINITE_CONNECTION_ATTEMPTS,
      );
      // The limit bounds the initial connection only. Once the server has
      // connected, mqtt.js reconnects indefinitely and errors are just logged,
      // so a running microservice is never torn down by this option.
      if (
        maxConnectionAttempts === INFINITE_CONNECTION_ATTEMPTS ||
        this.hasConnected
      ) {
        return;
      }
      if (++this.connectionAttempts === maxConnectionAttempts) {
        // The failure that is reported is the connection one, not a close one
        this.close().catch(closeErr => this.logger.error(closeErr));
        callback?.(err ?? new Error(CONNECTION_FAILED_MESSAGE));
      }
    });
  }

  public registerReconnectListener(client: MqttClient) {
    client.on(MqttEventsMap.RECONNECT, () => {
      this._status$.next(MqttStatus.RECONNECTING);

      this.logger.log('MQTT connection lost. Trying to reconnect...');
    });
  }

  public registerDisconnectListener(client: MqttClient) {
    client.on(MqttEventsMap.DISCONNECT, () => {
      this._status$.next(MqttStatus.DISCONNECTED);
    });
  }

  public registerCloseListener(client: MqttClient) {
    client.on(MqttEventsMap.CLOSE, () => {
      this._status$.next(MqttStatus.CLOSED);
    });
  }

  public registerConnectListener(client: MqttClient) {
    client.on(MqttEventsMap.CONNECT, () => {
      this.hasConnected = true;
      this._status$.next(MqttStatus.CONNECTED);
    });
  }

  public unwrap<T>(): T {
    if (!this.mqttClient) {
      throw new Error(
        'Not initialized. Please call the "listen"/"startAllMicroservices" method before accessing the server.',
      );
    }
    return this.mqttClient as T;
  }

  public on<
    EventKey extends keyof MqttEvents = keyof MqttEvents,
    EventCallback extends MqttEvents[EventKey] = MqttEvents[EventKey],
  >(event: EventKey, callback: EventCallback) {
    if (this.mqttClient) {
      this.mqttClient.on(event, callback as any);
    } else {
      this.pendingEventListeners.push({ event, callback });
    }
  }

  protected initializeSerializer(options: MqttOptions['options']) {
    this.serializer = options?.serializer ?? new MqttRecordSerializer();
  }
}
