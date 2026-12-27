import { EmptyError, fromEvent, lastValueFrom, merge, Observable } from 'rxjs';
import { first, map, share, tap } from 'rxjs/operators';
import {
  ECONNREFUSED,
  ENOTFOUND,
  MQTT_DEFAULT_MAX_MESSAGE_SIZE,
  MQTT_DEFAULT_URL,
  MQTT_MAX_TOPIC_LENGTH,
  MQTT_WILDCARD_ALL,
  MQTT_WILDCARD_SINGLE,
} from '../constants.js';
import { InvalidMqttTopicNameException } from '../errors/invalid-mqtt-topic-name.exception.js';
import { MaxPacketLengthExceededException } from '../errors/max-packet-length-exceeded.exception.js';
import { MaxMqttTopicLengthExceededException } from '../errors/max-mqtt-topic-length-exceeded.exception.js';
import {
  MqttEvents,
  MqttEventsMap,
  MqttStatus,
} from '../events/mqtt.events.js';
import {
  IncomingResponse,
  MqttOptions,
  PacketMetadata,
  ReadPacket,
  WritePacket,
} from '../interfaces/index.js';
import {
  MqttRecord,
  MqttRecordOptions,
} from '../record-builders/mqtt.record-builder.js';
import { MqttRecordSerializer } from '../serializers/mqtt-record.serializer.js';
import { hasPacketMetadata } from '../utils/packet-metadata.utils.js';
import { ClientProxy } from './client-proxy.js';
import { Logger } from '@nestjs/common';
import {
  loadPackage,
  loadPackageSync,
  isObject,
  isString,
} from '@nestjs/common/internal';
import { createRequire } from 'module';

let mqttPackage: any = null;

// To enable type safety for MQTT. This cant be uncommented by default
// because it would require the user to install the mqtt package even if they dont use MQTT
// Otherwise, TypeScript would fail to compile the code.
//
// type MqttClient = import('mqtt').MqttClient;
type MqttClient = any;

// Control characters (U+0000 included) and noncharacters, which the MQTT
// specification lets a broker close the connection over
const MQTT_DISALLOWED_TOPIC_CHARACTERS = /[\p{Cc}\p{Noncharacter_Code_Point}]/u;

/**
 * Throws for an MQTT 5 string property longer than a two-byte length allows.
 * mqtt-packet writes such a string without a check and throws halfway
 * through the packet; at QoS 1 and 2, mqtt.js has stored the packet by then
 * and sends it again, and throws again, on every reconnect.
 */
function assertPropertyLengths(properties: Record<string, any> | undefined) {
  const assertLength = (name: string, value: unknown) => {
    const length = isString(value)
      ? Buffer.byteLength(value)
      : Buffer.isBuffer(value)
        ? value.length
        : 0;
    if (length > MQTT_MAX_TOPIC_LENGTH) {
      throw new Error(
        `The MQTT 5 ${name} must not be longer than ${MQTT_MAX_TOPIC_LENGTH} bytes`,
      );
    }
  };
  if (!properties) {
    return;
  }
  assertLength('"contentType" property', properties.contentType);
  assertLength('"responseTopic" property', properties.responseTopic);
  assertLength('"correlationData" property', properties.correlationData);
  for (const [name, value] of Object.entries(properties.userProperties ?? {})) {
    assertLength('user property name', name);
    for (const item of Array.isArray(value) ? value : [value]) {
      assertLength('user property value', item);
    }
  }
}

/**
 * @publicApi
 */
export class ClientMqtt extends ClientProxy<MqttEvents, MqttStatus> {
  protected readonly logger = new Logger(ClientProxy.name);
  protected readonly subscriptionsCount = new Map<string, number>();
  private readonly pendingSubscriptions = new Map<
    string,
    Set<(err?: Error) => void>
  >();
  protected readonly url: string;
  protected readonly maxMessageSize: number;
  /* eslint-disable @typescript-eslint/no-redundant-type-constituents */
  protected mqttClient: MqttClient | null = null;
  protected connectionPromise: Promise<any> | null = null;
  private closeCount = 0;
  private readonly discardedClients = new WeakSet<MqttClient>();
  protected isInitialConnection = false;
  protected isReconnecting = false;
  protected pendingEventListeners: Array<{
    event: keyof MqttEvents;
    callback: MqttEvents[keyof MqttEvents];
  }> = [];

  constructor(protected readonly options: Required<MqttOptions>['options']) {
    super();
    this.url = this.getOptionsProp(this.options, 'url') ?? MQTT_DEFAULT_URL;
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

  public getRequestPattern(pattern: string): string {
    return pattern;
  }

  public getResponsePattern(pattern: string): string {
    return `${pattern}/reply`;
  }

  public async close() {
    this.closeCount++;
    // Taken over from the pending requests, which would each unsubscribe on
    // their own once failed. Nothing waits for that answer, except end().
    const replyTopics = [...this.subscriptionsCount.keys()];
    this.subscriptionsCount.clear();
    this.handleClose();
    // Reset first, so that an in-flight `connect()` or a `connect()` issued
    // while `endAsync()` is still pending starts a fresh connection that this
    // close leaves alone, and late events from the closing client are ignored.
    const mqttClient = this.mqttClient;
    this.mqttClient = null;
    this.connectionPromise = null;
    this.isInitialConnection = false;
    this.isReconnecting = false;
    this.subscriptionsCount.clear();
    this.pendingEventListeners = [];
    if (mqttClient) {
      if (isObject(mqttClient)) {
        this.discardedClients.add(mqttClient);
      }
      await this.unsubscribeFromReplyTopics(mqttClient, replyTopics);
      // mqtt stops reconnecting, then waits for the broker to acknowledge the
      // packets in flight. Without a connection that never happens.
      await mqttClient.endAsync(!mqttClient.connected);
    }
  }

  private async unsubscribeFromReplyTopics(
    mqttClient: MqttClient,
    topics: string[],
  ) {
    if (topics.length === 0 || !mqttClient.connected) {
      return;
    }
    try {
      await mqttClient.unsubscribeAsync(topics);
    } catch {
      // The connection was lost before the broker answered
    }
  }

  public handleClose() {
    this.pendingSubscriptions.clear();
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

  public async connect(): Promise<any> {
    if (this.mqttClient) {
      return this.connectionPromise!;
    }
    if (!mqttPackage) {
      // Only the first connection waits for the package. Another connect() or
      // a close() call may run in the meantime, so the state is checked again
      // once it is loaded.
      const closeCount = this.closeCount;
      mqttPackage = await loadPackage(
        'mqtt',
        ClientMqtt.name,
        () => import('mqtt'),
      );
      if (this.mqttClient) {
        return this.connectionPromise!;
      }
      if (this.closeCount !== closeCount) {
        throw new Error('Connection closed');
      }
    }
    const mqttClient = this.createClient();
    this.mqttClient = mqttClient;
    this.registerErrorListener(mqttClient);
    this.registerOfflineListener(mqttClient);
    this.registerReconnectListener(mqttClient);
    this.registerConnectListener(mqttClient);
    this.registerDisconnectListener(mqttClient);
    this.registerCloseListener(mqttClient);

    this.pendingEventListeners.forEach(({ event, callback }) =>
      mqttClient.on(event, callback),
    );

    const connect$ = this.connect$(mqttClient);
    const connectionPromise = lastValueFrom(
      this.mergeCloseEvent(mqttClient, connect$).pipe(share()),
    ).catch(err => {
      if (err instanceof EmptyError) {
        return;
      }
      // A client that does not reconnect on its own (reconnectPeriod 0) would
      // otherwise stay cached as the rejected attempt, so every later
      // connect() call replays the rejection instead of trying again.
      if (
        this.connectionPromise === connectionPromise &&
        mqttClient.options?.reconnectPeriod === 0
      ) {
        this.discardClient(mqttClient);
      }
      throw err;
    });
    this.connectionPromise = connectionPromise;
    return connectionPromise;
  }

  /**
   * Drops `client` when it is still the current one, so the next `connect()`
   * call starts over with a new client. Events a dropped client emits from now
   * on are ignored.
   */
  private discardClient(client: MqttClient) {
    if (isObject(client)) {
      this.discardedClients.add(client);
    }
    if (client !== this.mqttClient) {
      return;
    }
    // Requests sent through the dropped client can no longer get a reply
    this.handleClose();
    this.mqttClient = null;
    this.connectionPromise = null;
    // The next client has to attach the response listener and subscribe to
    // the reply channels again
    this.isInitialConnection = false;
    this.isReconnecting = false;
    this.subscriptionsCount.clear();
  }

  private isDiscardedClient(client: MqttClient): boolean {
    return (
      (isObject(client) && this.discardedClients.has(client)) ||
      (this.mqttClient !== null && this.mqttClient !== client)
    );
  }

  public mergeCloseEvent<T = any>(
    instance: MqttClient,
    source$: Observable<T>,
  ): Observable<T> {
    const close$ = fromEvent(instance, MqttEventsMap.CLOSE).pipe(
      tap({
        next: () => {
          this._status$.next(MqttStatus.CLOSED);
        },
      }),
      map((err: any) => {
        throw err;
      }),
    );
    return merge(source$, close$).pipe(first());
  }

  public createClient(): MqttClient {
    // connect() loads the package first; this keeps a direct call working
    mqttPackage ??= loadPackageSync('mqtt', ClientMqtt.name, () =>
      createRequire(import.meta.url)('mqtt'),
    );
    return mqttPackage.connect(this.url, this.options as MqttOptions);
  }

  public registerErrorListener(client: MqttClient) {
    client.on(MqttEventsMap.ERROR, (err: any) => {
      if (err.code === ECONNREFUSED || err.code === ENOTFOUND) {
        return;
      }
      this.logger.error(err);
    });
  }

  public registerOfflineListener(client: MqttClient) {
    client.on(MqttEventsMap.OFFLINE, () => {
      if (this.isDiscardedClient(client)) {
        return;
      }
      this.connectionPromise = Promise.reject(
        'Error: Connection lost. Trying to reconnect...',
      );

      // Prevent unhandled rejections
      this.connectionPromise.catch(() => {});
      this.logger.error('MQTT broker went offline.');
    });
  }

  public registerReconnectListener(client: MqttClient) {
    client.on(MqttEventsMap.RECONNECT, () => {
      if (this.isDiscardedClient(client)) {
        return;
      }
      this.isReconnecting = true;
      this._status$.next(MqttStatus.RECONNECTING);

      this.logger.log('MQTT connection lost. Trying to reconnect...');
    });
  }

  public registerDisconnectListener(client: MqttClient) {
    client.on(MqttEventsMap.DISCONNECT, () => {
      if (this.isDiscardedClient(client)) {
        return;
      }
      this._status$.next(MqttStatus.DISCONNECTED);
    });
  }

  public registerCloseListener(client: MqttClient) {
    client.on(MqttEventsMap.CLOSE, () => {
      if (this.isDiscardedClient(client)) {
        return;
      }
      this._status$.next(MqttStatus.CLOSED);

      // mqtt reconnects on the same client only while reconnectPeriod is set.
      // Once it gives up, drop the client so the next connect() call starts
      // over instead of returning the promise of a connection that is gone.
      // A reconnect the broker refused (CONNACK error) leaves "reconnecting"
      // set although mqtt gives up then too, so also check that its own
      // "close" listener, which runs first, scheduled another attempt. Its
      // timer is null when there is none.
      const willReconnect =
        client.reconnecting && client.reconnectTimer !== null;
      if (client === this.mqttClient && !willReconnect) {
        this.discardClient(client);
      }
    });
  }

  public registerConnectListener(client: MqttClient) {
    client.on(MqttEventsMap.CONNECT, () => {
      if (this.isDiscardedClient(client)) {
        return;
      }
      this.isReconnecting = false;
      this._status$.next(MqttStatus.CONNECTED);

      this.logger.log('Connected to MQTT broker');
      this.connectionPromise = Promise.resolve();

      if (!this.isInitialConnection) {
        this.isInitialConnection = true;
        client.on('message', this.createResponseCallback());
      }
    });
  }

  public on<
    EventKey extends keyof MqttEvents = keyof MqttEvents,
    EventCallback extends MqttEvents[EventKey] = MqttEvents[EventKey],
  >(event: EventKey, callback: EventCallback) {
    // Kept until `close()`, so the clients created later (e.g., after a
    // failed connect) get it as well
    this.pendingEventListeners.push({ event, callback });
    if (this.mqttClient) {
      this.mqttClient.on(event, callback as any);
    }
  }

  public unwrap<T>(): T {
    if (!this.mqttClient) {
      throw new Error(
        'Not initialized. Please call the "connect" method first.',
      );
    }
    return this.mqttClient as T;
  }

  public createResponseCallback(): (channel: string, buffer: Buffer) => any {
    return async (channel: string, buffer: Buffer) => {
      if (buffer.length > this.maxMessageSize) {
        // Decoding it could exhaust the heap, which ends the process. The id
        // is inside the reply, so the request fails when it times out.
        this.logger.error(
          `Dropped a response: ${new MaxPacketLengthExceededException(buffer.length).message}`,
        );
        return;
      }
      let packet: any;
      try {
        packet = JSON.parse(buffer.toString());
      } catch (err) {
        this.logger.debug(
          'MQTT response packet is not in json format, bypassing...',
        );
        packet = buffer.toString();
      }
      let incomingResponse: IncomingResponse;
      try {
        incomingResponse = await this.deserializer.deserialize(packet);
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
    };
  }

  protected publish(
    partialPacket: ReadPacket,
    callback: (packet: WritePacket) => any,
  ): () => void {
    let undoBookkeeping = () => {};
    try {
      const packet = this.assignPacketId(partialPacket);
      const pattern = this.normalizePattern(partialPacket.pattern);
      const responseChannel = this.getResponsePattern(pattern);
      this.assertTopicName(this.getRequestPattern(pattern));
      this.assertTopicName(responseChannel);
      this.assertTopicLength(this.getRequestPattern(pattern));
      this.assertTopicLength(responseChannel);

      // Counted right away rather than once published: a request that waits
      // for the broker to acknowledge the subscription depends on it as well,
      // so a concurrent request that finishes first must not unsubscribe.
      const subscriptionsCount =
        this.subscriptionsCount.get(responseChannel) || 0;
      this.subscriptionsCount.set(responseChannel, subscriptionsCount + 1);
      let isCounted = true;

      undoBookkeeping = () => {
        if (!isCounted) {
          return;
        }
        isCounted = false;
        this.setSubscriptionsCount(
          responseChannel,
          (this.subscriptionsCount.get(responseChannel) || 1) - 1,
        );
        this.routingMap.delete(packet.id);
      };

      const publishPacket = () => {
        if (!isCounted) {
          return;
        }

        try {
          const options =
            isObject(packet?.data) && packet.data instanceof MqttRecord
              ? packet.data.options
              : undefined;
          // The metadata travels as user properties, not in the payload
          const { metadata, ...outgoingPacket } = packet;
          const serializedPacket: string | Buffer =
            this.serializer.serialize(outgoingPacket);

          this.mqttClient!.publish(
            this.getRequestPattern(pattern),
            serializedPacket,
            this.mergePacketOptions(options, metadata),
            (err?: Error) => {
              if (err && isCounted) {
                cleanup();
                callback({ err });
              }
            },
          );
        } catch (err) {
          // The broker can acknowledge the subscription later, so this runs
          // outside the outer catch and has to undo its own work. The
          // subscription is part of that work, as long as no other request
          // still counts on it: a pattern may be made of request data, in
          // which case nothing would ever reuse the topic, while mqtt.js
          // would subscribe to it again on every reconnect.
          cleanup();
          callback({ err });
        }
      };

      const cleanup = () => {
        if (!isCounted) {
          return;
        }
        isCounted = false;
        this.pendingSubscriptions.get(responseChannel)?.delete(onSubscribed);
        this.unsubscribeFromChannel(responseChannel);
        this.routingMap.delete(packet.id);
      };

      // Registered before the subscription is acknowledged, so that
      // `handleClose()` fails a request that still waits for it as well
      this.routingMap.set(packet.id, callback);

      const onSubscribed = (err?: Error) => {
        if (err) {
          cleanup();
          return callback({ err });
        }
        publishPacket();
      };

      // A second subscribe to the same topic can complete locally in mqtt.js
      // before the broker has acknowledged the first one. Share its SUBACK.
      const pending = this.pendingSubscriptions.get(responseChannel);
      if (pending) {
        pending.add(onSubscribed);
      } else if (subscriptionsCount > 0) {
        publishPacket();
      } else {
        const waiting = new Set([onSubscribed]);
        this.pendingSubscriptions.set(responseChannel, waiting);
        this.mqttClient!.subscribe(responseChannel, (err?: Error | null) => {
          if (this.pendingSubscriptions.get(responseChannel) !== waiting) {
            return;
          }
          this.pendingSubscriptions.delete(responseChannel);
          waiting.forEach(notify => notify(err ?? undefined));
        });
      }

      return cleanup;
    } catch (err) {
      undoBookkeeping();
      callback({ err });
      return () => {};
    }
  }

  protected dispatchEvent(packet: ReadPacket): Promise<any> {
    const pattern = this.normalizePattern(packet.pattern);
    this.assertTopicName(pattern);
    this.assertTopicLength(pattern);
    const options =
      isObject(packet?.data) && packet.data instanceof MqttRecord
        ? packet.data.options
        : undefined;

    const { metadata, ...outgoingPacket } = packet;
    const serializedPacket: string | Buffer =
      this.serializer.serialize(outgoingPacket);
    return new Promise<void>((resolve, reject) =>
      this.mqttClient!.publish(
        pattern,
        serializedPacket,
        this.mergePacketOptions(options, metadata),
        (err: any) => (err ? reject(err) : resolve()),
      ),
    );
  }

  protected unsubscribeFromChannel(channel: string) {
    const subscriptionCount = this.subscriptionsCount.get(channel);
    if (subscriptionCount === undefined) {
      // `close()` has taken the reply topics over
      return;
    }
    this.setSubscriptionsCount(channel, subscriptionCount - 1);

    if (subscriptionCount - 1 <= 0) {
      this.mqttClient!.unsubscribe(channel);
    }
  }

  /**
   * Keeps only the channels that requests wait on. Patterns can be built from
   * request data (e.g., one per device), so a channel nobody waits on any
   * longer must not leave an entry behind.
   */
  private setSubscriptionsCount(channel: string, count: number) {
    if (count > 0) {
      this.subscriptionsCount.set(channel, count);
    } else {
      this.subscriptionsCount.delete(channel);
      this.pendingSubscriptions.delete(channel);
    }
  }

  /**
   * A topic's length is encoded in two bytes. mqtt.js only fails on a longer
   * topic once it has written the start of the packet, so the broker would
   * read the packets sent after it as the rest of that packet.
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

  /**
   * A topic name cannot hold the wildcards of topic filters, nor U+0000, and
   * a broker may close the connection over a control character or a
   * noncharacter in it. mqtt.js only checks the filters it subscribes to, so
   * it would send such a topic, and the broker would close the connection
   * that every request of this client shares. A pattern can be built from
   * request data.
   */
  protected assertTopicName(topic: string) {
    if (
      topic.includes(MQTT_WILDCARD_SINGLE) ||
      topic.includes(MQTT_WILDCARD_ALL) ||
      MQTT_DISALLOWED_TOPIC_CHARACTERS.test(topic)
    ) {
      throw new InvalidMqttTopicNameException();
    }
  }

  protected initializeSerializer(options: MqttOptions['options']) {
    this.serializer = options?.serializer ?? new MqttRecordSerializer();
  }

  protected mergePacketOptions(
    requestOptions?: MqttRecordOptions,
    metadata?: PacketMetadata,
  ): MqttRecordOptions | undefined {
    // MQTT 3 has no user properties, so the packet metadata only travels
    // over MQTT 5
    const metadataProperties =
      this.options?.protocolVersion === 5 && hasPacketMetadata(metadata)
        ? metadata
        : undefined;
    if (
      !requestOptions &&
      !this.options?.userProperties &&
      !metadataProperties
    ) {
      return undefined;
    }

    // Cant just spread objects as MQTT won't deliver
    // any message with empty object as "userProperties" field
    // @url https://github.com/nestjs/nest/issues/14079
    let options: MqttRecordOptions = {};
    if (requestOptions) {
      options = { ...requestOptions };
    }
    if (this.options?.userProperties || metadataProperties) {
      options.properties = {
        ...options.properties,
        userProperties: {
          // The packet metadata only fills in what neither the record nor
          // the client options set
          ...metadataProperties,
          ...this.options?.userProperties,
          ...options.properties?.userProperties,
        },
      };
    }
    // MQTT 3 has no properties, so mqtt-packet does not write them
    if (this.options?.protocolVersion === 5) {
      assertPropertyLengths(options.properties);
    }
    return options;
  }
}
