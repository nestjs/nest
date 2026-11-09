import {
  CONNECTION_FAILED_MESSAGE,
  MQTT_DEFAULT_URL,
  MQTT_MAX_TOPIC_LENGTH,
  MQTT_SEPARATOR,
  MQTT_WILDCARD_ALL,
  MQTT_WILDCARD_SINGLE,
  NO_MESSAGE_HANDLER,
} from '../constants.js';
import { MqttContext } from '../ctx-host/mqtt.context.js';
import { Transport } from '../enums/index.js';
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
import { isUndefined } from '@nestjs/common/internal';

const INFINITE_CONNECTION_ATTEMPTS = -1;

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
  protected mqttClient: MqttClient;
  private closeCount = 0;
  protected connectionAttempts = 0;
  protected hasConnected = false;
  protected pendingEventListeners: Array<{
    event: keyof MqttEvents;
    callback: MqttEvents[keyof MqttEvents];
  }> = [];
  /**
   * The pattern each subscription was made for, by its MQTT 5 subscription
   * identifier.
   */
  protected readonly patternsBySubscriptionId = new Map<number, string>();

  constructor(private readonly options: Required<MqttOptions>['options']) {
    super();
    this.url = this.getOptionsProp(options, 'url', MQTT_DEFAULT_URL);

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

    this.patternsBySubscriptionId.clear();
    if (this.options?.protocolVersion !== 5) {
      return this.subscribeToPatterns(mqttClient, false);
    }
    // A broker delivers a message once for every subscription it matches, or
    // once for all of them, with only its topic. Under MQTT 5 each
    // subscription is given an identifier, which the broker sends back with
    // the message, so that every handler whose filter matched runs, once.
    // Only once the CONNACK tells that the broker supports them: some (e.g.
    // AWS IoT Core) disconnect a client that sends one.
    mqttClient.once(MqttEventsMap.CONNECT, (connack?: Record<string, any>) =>
      this.subscribeToPatterns(
        mqttClient,
        connack?.properties?.subscriptionIdentifiersAvailable !== false,
      ),
    );
  }

  private subscribeToPatterns(
    mqttClient: MqttClient,
    useSubscriptionIds: boolean,
  ) {
    const registeredPatterns = [...this.messageHandlers.keys()];
    registeredPatterns.forEach((pattern, index) => {
      const handler = this.messageHandlers.get(pattern)!;
      const { extras } = handler;

      const globalSubscribeOptions = this.getOptionsProp(
        this.options,
        'subscribeOptions',
      );
      let subscribeOptions =
        extras?.qos !== undefined
          ? { ...globalSubscribeOptions, qos: extras.qos }
          : globalSubscribeOptions;

      if (useSubscriptionIds) {
        const subscriptionIdentifier = index + 1;
        this.patternsBySubscriptionId.set(subscriptionIdentifier, pattern);
        const { properties } = (subscribeOptions ?? {}) as {
          properties?: Record<string, unknown>;
        };
        subscribeOptions = {
          ...subscribeOptions,
          properties: { ...properties, subscriptionIdentifier },
        } as typeof subscribeOptions;
      }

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
    if (mqttClient && this.getOptionsProp(this.options, 'gracefulShutdown')) {
      await this.stopReceivingMessages(mqttClient);
      await this.waitForHandlersInFlight(
        this.getOptionsProp(this.options, 'gracePeriod'),
      );
    }
    // Awaited, so that a close() the caller awaits really has the connection
    // closed, as with the other transports: mqtt closes it on a later tick and
    // the broker still delivers to it until then. mqtt stops reconnecting,
    // then waits for the broker to acknowledge the packets in flight (e.g. a
    // QoS 1 reply). Without a connection that never happens.
    await mqttClient?.endAsync(!mqttClient.connected);
  }

  private async stopReceivingMessages(mqttClient: MqttClient) {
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
    try {
      await mqttClient.unsubscribeAsync(topics);
    } catch {
      // The connection was lost before the broker answered. The next one does
      // not resubscribe either.
    }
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
    const rawPacket = this.parseMessage(buffer.toString());
    if (this.isOwnReply(channel, rawPacket)) {
      return;
    }
    const packet = await this.deserializer.deserialize(rawPacket, { channel });
    const mqttContext = new MqttContext([channel, originalPacket!]);
    const subscribedPatterns = this.getSubscribedPatterns(
      channel,
      originalPacket,
    );
    if (subscribedPatterns) {
      await Promise.all(
        subscribedPatterns.map(pattern =>
          this.handlePacket(channel, pattern, packet, pub, mqttContext, true),
        ),
      );
      return;
    }
    return this.handlePacket(channel, channel, packet, pub, mqttContext);
  }

  /**
   * The patterns of the subscriptions a message was delivered for, from the
   * subscription identifiers the broker sent with it, if any.
   */
  private getSubscribedPatterns(
    channel: string,
    originalPacket?: Record<string, any>,
  ): string[] | undefined {
    const ids = originalPacket?.properties?.subscriptionIdentifier;
    if (isUndefined(ids) || this.patternsBySubscriptionId.size === 0) {
      return undefined;
    }
    const patterns = ([] as number[])
      .concat(ids)
      .map(id => this.patternsBySubscriptionId.get(id))
      // A persistent session can keep an identifier of a filter that is gone,
      // now numbered for another one, so check that the filter is the topic's.
      .filter(
        (pattern): pattern is string =>
          !isUndefined(pattern) &&
          this.matchMqttPattern(
            this.removeHandlerKeySharedPrefix(pattern),
            channel,
          ),
      );
    return patterns.length > 0 ? [...new Set(patterns)] : undefined;
  }

  private async handlePacket(
    channel: string,
    pattern: string,
    packet: ReadPacket,
    pub: MqttClient,
    mqttContext: MqttContext,
    isSubscriptionPattern = false,
  ): Promise<any> {
    if (isUndefined((packet as IncomingRequest).id)) {
      return this.handleEvent(pattern, packet, mqttContext);
    }
    this.assertValidPacketId((packet as IncomingRequest).id);
    const publish = this.getPublisher(
      pub,
      mqttContext,
      (packet as IncomingRequest).id,
    );
    const handler = this.getHandlerByPattern(pattern);

    if (!handler) {
      const status = 'error';
      const noHandlerPacket = {
        id: (packet as IncomingRequest).id,
        status,
        err: NO_MESSAGE_HANDLER,
      };
      return publish(noHandlerPacket);
    }
    if (
      isSubscriptionPattern &&
      !handler.isEventHandler &&
      handler !== this.getAnsweringMessageHandler(channel)
    ) {
      // The broker delivers the request for every message handler whose
      // filter matches its topic, and a single one answers it
      return;
    }
    if (
      isSubscriptionPattern &&
      handler.isEventHandler &&
      this.isAnsweredByMessageHandler(channel)
    ) {
      // The broker delivers the request for the message handler's
      // subscription as well, and that handler answers it
      return this.handleEvent(pattern, packet, mqttContext);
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

  /**
   * Whether a message handler's filter matches the topic a request was
   * published to.
   */
  private isAnsweredByMessageHandler(topic: string) {
    return !!this.getAnsweringMessageHandler(topic);
  }

  /**
   * The message handler that answers a request published to a topic: the one
   * subscribed to the topic itself, or else the first whose filter matches it.
   */
  private getAnsweringMessageHandler(topic: string) {
    const exactHandler = this.messageHandlers.get(topic);
    if (exactHandler && !exactHandler.isEventHandler) {
      return exactHandler;
    }
    for (const [pattern, handler] of this.messageHandlers) {
      if (
        !handler.isEventHandler &&
        this.matchMqttPattern(this.removeHandlerKeySharedPrefix(pattern), topic)
      ) {
        return handler;
      }
    }
    return undefined;
  }

  public getPublisher(
    client: MqttClient,
    context: MqttContext,
    id: string,
  ): any {
    // Checked before the handler runs, as none of its replies could be sent
    this.assertTopicLength(this.getReplyPattern(context.getTopic()));

    return (response: any) => {
      Object.assign(response, { id });

      const options =
        response.response instanceof MqttRecord
          ? response.response.options
          : {};

      const outgoingResponse: string | Buffer =
        this.serializer.serialize(response);

      return client.publish(
        this.getReplyPattern(context.getTopic()),
        outgoingResponse,
        options,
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
    // "admin/reset". Only the topic of an object pattern is decoded, so that
    // its keys are sorted as the handler's are.
    const route = pattern.startsWith('{')
      ? this.getRouteFromPattern(pattern)
      : pattern;
    if (this.messageHandlers.has(route)) {
      return this.messageHandlers.get(route) || null;
    }

    // Wildcard filters are matched against the topic itself: decoding moves
    // its levels around ('/' inside a JSON string is a level separator), so
    // the decoded topic can match a filter that the topic does not.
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
