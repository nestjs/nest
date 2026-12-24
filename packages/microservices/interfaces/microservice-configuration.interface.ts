import type { InjectionToken, Type } from '@nestjs/common';
import { TlsOptions } from 'tls';
import { Transport } from '../enums/transport.enum.js';
import { ChannelOptions } from '../external/grpc-options.interface.js';
import type { KafkaDriver } from './kafka-driver-types.interface.js';
import {
  ConsumerConfig,
  ConsumerRunConfig,
  ConsumerSubscribeTopics,
  KafkaConfig,
  ProducerConfig,
  ProducerRecord,
} from '../external/kafka.interface.js';
import type * as Platformatic from '../external/platformatic-kafka.interface.js';
import { MqttClientOptions, QoS } from '../external/mqtt-options.interface.js';
import { IORedisOptions } from '../external/redis.interface.js';
import {
  AmqpConnectionManagerSocketOptions,
  AmqplibQueueOptions,
  RmqUrl,
} from '../external/rmq-url.interface.js';
import { TcpSocket } from '../helpers/index.js';
import { CustomTransportStrategy } from './custom-transport-strategy.interface.js';
import { Deserializer } from './deserializer.interface.js';
import { Serializer } from './serializer.interface.js';

export type MicroserviceOptions =
  | GrpcOptions
  | TcpOptions
  | RedisOptions
  | NatsOptions
  | MqttOptions
  | RmqOptions
  | KafkaOptions
  | CustomStrategy;

export type TransportId = Transport | symbol;

export type AsyncMicroserviceOptions = {
  inject: InjectionToken[];
  useFactory: (...args: any[]) => MicroserviceOptions;
};

export type AsyncOptions<T extends object> = {
  inject: InjectionToken[];
  useFactory: (...args: any[]) => T;
};

/**
 * @publicApi
 */
export interface CustomStrategy {
  strategy: CustomTransportStrategy;
  options?: Record<string, any>;
}

/**
 * @publicApi
 */
export interface GrpcOptions {
  transport?: Transport.GRPC;
  options: {
    url?: string;
    maxSendMessageLength?: number;
    maxReceiveMessageLength?: number;
    maxMetadataSize?: number;
    keepalive?: {
      keepaliveTimeMs?: number;
      keepaliveTimeoutMs?: number;
      keepalivePermitWithoutCalls?: number;
      http2MaxPingsWithoutData?: number;
      http2MinTimeBetweenPingsMs?: number;
      http2MinPingIntervalWithoutDataMs?: number;
      http2MaxPingStrikes?: number;
    };
    channelOptions?: ChannelOptions;
    credentials?: any;
    protoPath?: string | string[];
    package: string | string[];
    protoLoader?: string;
    packageDefinition?: any;
    /**
     * When enabled, closing the server stops accepting calls and waits for
     * the calls in progress to finish ("tryShutdown()"), for "gracePeriod" at
     * most, before it cancels those still running ("forceShutdown()").
     * Applies only to the server.
     * @default false
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds to wait for
     * the calls in progress before cancelling those still running. Set it to
     * 0 to cancel them at once, or to a larger value to wait longer (e.g.,
     * for long-running streams). Applies only to the server.
     * @default 10000
     */
    gracePeriod?: number;
    /**
     * Maximum number of responses of a streaming call that may wait for a
     * client that is not reading them (default: 1000). A handler's Observable
     * cannot be paused, so what it emits meanwhile is held in memory; once
     * more than this many responses wait, the call is failed with
     * RESOURCE_EXHAUSTED and the Observable is unsubscribed from. Responses
     * a handler emits in one go while its client is keeping up, such as a
     * result returned with `from(rows)`, are not counted. The limit applies
     * to each call: to limit the calls a connection can have open at once,
     * set "grpc.max_concurrent_streams" in "channelOptions".
     * Set to 0 to disable.
     */
    maxPendingResponses?: number;
    onLoadPackageDefinition?: (pkg: any, server: any) => void;
    loader?: {
      keepCase?: boolean;
      alternateCommentMode?: boolean;
      longs?: Function;
      enums?: Function;
      bytes?: Function;
      defaults?: boolean;
      arrays?: boolean;
      objects?: boolean;
      oneofs?: boolean;
      json?: boolean;
      includeDirs?: string[];
    };
  };
}

/**
 * @publicApi
 */
export interface TcpOptions {
  transport?: Transport.TCP;
  options?: {
    /**
     * The host to listen on (default: 'localhost'). An empty value
     * (undefined, null or '') means 'localhost' as well. Set it to '0.0.0.0'
     * or '::' to accept connections on every interface.
     */
    host?: string;
    port?: number;
    retryAttempts?: number;
    retryDelay?: number;
    serializer?: Serializer;
    tlsOptions?: TlsOptions;
    deserializer?: Deserializer;
    socketClass?: Type<TcpSocket>;
    /**
     * Maximum buffer size in characters (default: 16 * 1024 * 1024, which a
     * string holds in 16 to 32MB). This limit prevents memory exhaustion
     * when receiving large TCP messages; a packet declaring a greater length
     * is rejected before any of it is buffered. A complete packet is parsed
     * in one go, which blocks the event loop meanwhile, and the parsed value
     * can take many times the memory of its text (about 40 bytes per
     * character for an array of small objects), so raise it with care.
     * A packet longer than this limit is also refused before it is sent, and
     * only the request, reply or event it carries fails, so raise it on both
     * ends of the connection.
     */
    maxBufferSize?: number;
    /**
     * How long a peer may stay silent in the middle of a packet before the
     * connection is dropped, in milliseconds (default: 30000). The timer is
     * refreshed on every read, so it never interrupts a slow but progressing
     * transfer (see "messageReceiveTimeout"); it only fires when a peer stops
     * sending mid-packet, which would otherwise pin the partial packet in
     * memory indefinitely.
     * Set to 0 to disable.
     */
    incompleteMessageTimeout?: number;
    /**
     * How long a peer may take to send a single packet, from its first
     * character to its last, before the connection is dropped, in milliseconds
     * (default: 300000). Unlike "incompleteMessageTimeout", it is not extended
     * by further reads, so a peer cannot hold a partial packet in memory by
     * sending a little now and then. Time spent with reading suspended due to
     * backpressure does not count. Set to 0 to disable.
     */
    messageReceiveTimeout?: number;
    /**
     * Maximum number of response bytes that may sit queued for a single peer
     * that is not reading them, in bytes (default: 128MB). Reading from a peer
     * is suspended while its outgoing buffer is backed up, and the connection
     * is dropped once this limit is passed. Set to 0 to disable.
     */
    maxSendBufferSize?: number;
    /**
     * How long the responses queued for a peer may go without any of them
     * being written out, while reading from that peer is suspended, before
     * the connection is dropped, in milliseconds (default: 30000). The timer
     * is refreshed whenever queued responses have been written out in full,
     * so a peer that keeps reading is given more time, while one that stops
     * reading can no longer hold its responses, up to "maxSendBufferSize",
     * in memory indefinitely. Set to 0 to disable.
     *
     * It also bounds how long messages may wait because of
     * "maxConcurrentMessages" with no pending message settling.
     */
    drainTimeout?: number;
    /**
     * How many messages of a single peer may be handled at the same time
     * (default: 1000). A message counts from the moment it is read until its
     * handler, and the stream the handler returned, have settled. Later
     * messages wait, and once more than "maxBufferSize" characters are
     * waiting, reading from the peer is suspended. If messages wait and none
     * of its pending messages settles for "drainTimeout", the connection is
     * dropped, which also ends the streams still pending on it. Set to 0 to
     * disable.
     *
     * A client that unsubscribes does not end the stream on the server, so a
     * stream that never completes on its own (e.g. "interval()") keeps its
     * slot until the connection closes. A client shared by many callers of
     * such a pattern needs a higher limit or a connection of its own. Each
     * pending message also keeps its parsed request in memory until it
     * settles, so a long-lived stream should limit what its request may hold.
     */
    maxConcurrentMessages?: number;
    /**
     * When enabled, closing the server keeps the connections that have
     * requests or events being handled open until those are done, for
     * "gracePeriod" at most, and takes no further message from them. The
     * other connections are closed right away. (default: false)
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds before every
     * connection is closed. (default: 10000)
     */
    gracePeriod?: number;
  };
}

/**
 * @publicApi
 */
export interface RedisOptions {
  transport?: Transport.REDIS;
  options?: {
    host?: string;
    port?: number;
    retryAttempts?: number;
    retryDelay?: number;
    /**
     * Use `psubscribe`/`pmessage` to enable wildcards in the patterns
     */
    wildcards?: boolean;
    /**
     * With "wildcards", the maximum length, in characters, of the channel a
     * request matched by a wildcard pattern may be published to (default:
     * 1024). Its replies are published on a copy of that channel, which the
     * sender chooses. A request on a longer channel is dropped and an error
     * is logged. Set to 0 to disable.
     */
    maxWildcardChannelLength?: number;
    /**
     * Maximum length of a message, in characters (in bytes for a client with
     * "returnBuffers"). The server logs and skips a larger message instead of
     * decoding it, and the client drops a larger reply, whose request then
     * fails only when it times out, since its id is inside the reply.
     * Decoding JSON can take dozens of times the size of the message in
     * memory, so a process with a small heap may need a lower limit.
     * @default 16777216 (16 MiB)
     */
    maxMessageSize?: number;
    /**
     * When enabled, closing the server first stops receiving messages, then
     * waits for the requests and events being handled, for "gracePeriod" at
     * most, before it closes its connections. (default: false)
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds to wait for
     * the requests and events being handled. (default: 10000)
     */
    gracePeriod?: number;
    /**
     * Applies only to the client configuration. When enabled, the client
     * listens to ioredis's `messageBuffer` event instead of `message` so
     * non-JSON reply payloads reach the deserializer as raw `Buffer`
     * instances rather than UTF-8 strings. (default: false)
     */
    returnBuffers?: boolean;
    serializer?: Serializer;
    deserializer?: Deserializer;
  } & IORedisOptions;
}

/**
 * @publicApi
 */
export interface MqttOptions {
  transport?: Transport.MQTT;
  options?: MqttClientOptions & {
    url?: string;
    serializer?: Serializer;
    deserializer?: Deserializer;
    subscribeOptions?: {
      /**
       * The QoS
       */
      qos: QoS;
      /*
       * No local flag
       * */
      nl?: boolean;
      /*
       * Retain as Published flag
       * */
      rap?: boolean;
      /*
       * Retain Handling option
       * */
      rh?: number;
    };
    userProperties?: Record<string, string | string[]>;
    /**
     * Maximum size of a message payload in bytes. The server logs and skips
     * a larger message instead of decoding it, and the client drops a larger
     * reply, whose request then fails only when it times out, since its id is
     * inside the reply. Decoding JSON can take dozens of times the size of the
     * payload in memory, so a process with a small heap may need a lower
     * limit.
     * @default 16777216 (16 MiB)
     */
    maxMessageSize?: number;
    /**
     * Maximum number of connection attempts before the server gives up and
     * reports the failure to the bootstrap callback.
     * Applies only to the server configuration, and only to the initial
     * connection - once connected, reconnections are retried indefinitely.
     * -1 === infinite
     * @default -1
     */
    maxConnectionAttempts?: number;
    /**
     * When enabled, closing the server first stops receiving messages, then
     * waits for the requests and events being handled, for "gracePeriod" at
     * most, before it closes its connection. Applies only to the server
     * configuration. With a persistent session ("clean: false", plus a
     * "sessionExpiryInterval" on MQTT 5), unsubscribing removes the
     * subscriptions from the session, so QoS 1 and 2 messages published to a
     * non-shared subscription while the instance restarts are not queued for
     * it. (default: false)
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds to wait for
     * the requests and events being handled. (default: 10000)
     */
    gracePeriod?: number;
  };
}

/**
 * @publicApi
 */
export interface NatsOptions {
  transport?: Transport.NATS;
  options?: {
    headers?: Record<string, string>;
    authenticator?: any;
    debug?: boolean;
    ignoreClusterUpdates?: boolean;
    inboxPrefix?: string;
    encoding?: string;
    name?: string;
    user?: string;
    pass?: string;
    maxPingOut?: number;
    maxReconnectAttempts?: number;
    reconnectTimeWait?: number;
    reconnectJitter?: number;
    reconnectJitterTLS?: number;
    reconnectDelayHandler?: any;
    servers?: string[] | string;
    nkey?: any;
    reconnect?: boolean;
    pedantic?: boolean;
    tls?: any;
    queue?: string;
    serializer?: Serializer;
    deserializer?: Deserializer;
    userJWT?: string;
    nonceSigner?: any;
    userCreds?: any;
    useOldRequestStyle?: boolean;
    pingInterval?: number;
    preserveBuffers?: boolean;
    waitOnFirstConnect?: boolean;
    verbose?: boolean;
    noEcho?: boolean;
    noRandomize?: boolean;
    timeout?: number;
    token?: string;
    yieldTime?: number;
    tokenHandler?: any;
    /**
     * When enabled, closing the server first unsubscribes from every subject,
     * then waits for the requests and events being handled, for "gracePeriod"
     * at most, before it closes the connection. (default: false)
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds to wait for
     * the requests and events being handled. (default: 10000)
     */
    gracePeriod?: number;
    [key: string]: any;
  };
}

/**
 * @publicApi
 */
export interface RmqOptions {
  transport?: Transport.RMQ;
  options?: {
    /**
     * An array of connection URLs to try in order.
     */
    urls?: string[] | RmqUrl[];
    /**
     * The name of the queue.
     */
    queue?: string;
    /**
     * A prefetch count for this channel. The count given is the maximum number of messages sent over the channel that can be awaiting acknowledgement;
     * once there are count messages outstanding, the server will not send more messages on this channel until one or more have been acknowledged.
     */
    prefetchCount?: number;
    /**
     * Sets the per-channel behavior for prefetching messages.
     */
    isGlobalPrefetchCount?: boolean;
    /**
     * Amqplib queue options.
     * @see https://amqp-node.github.io/amqplib/channel_api.html#channel_assertQueue
     */
    queueOptions?: AmqplibQueueOptions;
    /**
     * AMQP Connection Manager socket options.
     */
    socketOptions?: AmqpConnectionManagerSocketOptions;
    /**
     * If true, the broker won’t expect an acknowledgement of messages delivered to this consumer; i.e., it will dequeue messages as soon as they’ve been sent down the wire.
     * @default true
     */
    noAck?: boolean;
    /**
     * With "noAck" set to false, negatively acknowledges, without requeue, the
     * message of an event or request handler that fails with an internal
     * error: an exception other than an `RpcException`, which the exception
     * filters answer with "Internal server error" (e.g. a payload that a
     * validation pipe rejects). Such a message otherwise stays unacknowledged,
     * holding a "prefetchCount" slot, until the channel closes, and the broker
     * then delivers it again. The dead letter exchange of the queue receives
     * it; without one, the broker discards it. A request is still answered
     * with the error.
     *
     * An `RpcException` (e.g. a guard refusing the message) leaves the message
     * as it is, as does a handler that succeeds: acknowledge those yourself.
     * So does a message that has been passed to `ack`, `nack` or `reject` of
     * its channel already, e.g. by an interceptor. A message settled in bulk
     * ("allUpTo", "ackAll", "nackAll"), or after its handler has ended, is
     * not seen as such: settled twice, it makes the broker close the channel,
     * and the server stops consuming until it reconnects.
     * Applies only to the consumer configuration.
     * @default false
     */
    nackOnInternalError?: boolean;
    /**
     * A name which the server will use to distinguish message deliveries for the consumer; mustn’t be already in use on the channel. It’s usually easier to omit this, in which case the server will create a random name and supply it in the reply.
     */
    consumerTag?: string;
    /**
     * A serializer for the message payload.
     */
    serializer?: Serializer;
    /**
     * A deserializer for the message payload.
     */
    deserializer?: Deserializer;
    /**
     * A reply queue for the producer.
     * @default 'amq.rabbitmq.reply-to'
     */
    replyQueue?: string;
    /**
     * If truthy, the message will survive broker restarts provided it’s in a queue that also survives restarts.
     */
    persistent?: boolean;
    /**
     * Additional headers to be sent with every message.
     * Applies only to the producer configuration.
     */
    headers?: Record<string, string>;
    /**
     * When true, a queue will not be asserted before consuming.
     * @default false
     */
    noAssert?: boolean;
    /**
     * Name for the exchange. Defaults to the queue name when "wildcards" is set to true or "exchangeType" is 'fanout'.
     * @default ''
     */
    exchange?: string;
    /**
     * Type of the exchange.
     * Accepts the AMQP standard types ('direct', 'fanout', 'topic', 'headers') or any custom exchange type name provided as a string literal.
     * @default 'topic'
     */
    exchangeType?: 'direct' | 'fanout' | 'topic' | 'headers' | (string & {});
    /**
     * Exchange arguments
     */
    exchangeArguments?: Record<string, string>;
    /**
     * Additional routing key for the topic exchange.
     */
    routingKey?: string;
    /**
     * Set to true only if you want to use Topic Exchange for routing messages to queues.
     * Enabling this will allow you to use wildcards (*, #) as message and event patterns.
     * @see https://www.rabbitmq.com/tutorials/tutorial-five-python#topic-exchange
     * @default false
     */
    wildcards?: boolean;
    /**
     * Maximum size of a message body in bytes. The server logs and skips a
     * larger message instead of decoding it (it is negatively acknowledged,
     * without requeue, when "noAck" is false, and a request is answered with an
     * error), and the client fails the request that a larger reply answers.
     * The server also applies it to its own replies: a larger reply fails
     * before it is published (RabbitMQ closes the channel on a message above
     * its "max_message_size", 16 MiB by default since 4.0), and the requester
     * gets an error instead. Decoding JSON can take dozens of times the size
     * of the body in memory, so a process with a small heap may need a lower
     * limit.
     * @default 16777216 (16 MiB)
     */
    maxMessageSize?: number;
    /**
     * Maximum number of connection attempts.
     * Applies only to the consumer configuration.
     * -1 === infinite
     * @default -1
     */
    maxConnectionAttempts?: number;
    /**
     * When enabled, closing the server first cancels its consumer, then waits
     * for the requests and events being handled, for "gracePeriod" at most,
     * before it closes its channel and its connection.
     * Applies only to the consumer configuration.
     * @default false
     */
    gracefulShutdown?: boolean;
    /**
     * With "gracefulShutdown", the longest time in milliseconds to wait for
     * the requests and events being handled.
     * @default 10000
     */
    gracePeriod?: number;
  };
}

/**
 * @publicApi
 */
export interface KafkaParserConfig {
  keepBinary?: boolean;
  /**
   * Maximum size of a message in bytes, after decompression: its key, its
   * headers and, unless `keepBinary` is set, its value. A larger message is
   * logged and skipped instead of being decoded.
   * @default 16777216 (16 MiB)
   */
  maxMessageSize?: number;
}

/**
 * The options of a Kafka server or client that do not depend on its client
 * library.
 *
 * @publicApi
 */
export interface KafkaTransportOptions {
  /**
   * Defaults to `"-server"` on server side and `"-client"` on client side.
   */
  postfixId?: string;
  serializer?: Serializer;
  deserializer?: Deserializer;
  parser?: KafkaParserConfig;
  producerOnlyMode?: boolean;
  /**
   * The longest time in milliseconds that closing the server waits, once
   * its consumer has disconnected, for the requests and events still being
   * handled (e.g., the rest of a stream that a handler returned, or a reply
   * still being serialized or published) before it disconnects its
   * producer. Set it to `0` to disconnect the producer without waiting.
   * Applies only to the server.
   * @default 10000
   */
  gracePeriod?: number;
}

/**
 * The options of a Kafka server or client that runs on kafkajs.
 *
 * @publicApi
 */
export interface KafkajsTransportOptions extends KafkaTransportOptions {
  /**
   * The client library to run on. Defaults to `'kafkajs'`. To run on
   * `@platformatic/kafka`, type the options as `KafkaOptions<'platformatic'>`.
   */
  driver?: 'kafkajs';
  client?: KafkaConfig;
  consumer?: ConsumerConfig;
  /**
   * Options passed to KafkaJS consumer.run().
   * Note: `partitionsConsumedConcurrently` (KafkaJS parameter) controls
   * concurrent processing at the partition level (not topic level).
   */
  run?: Omit<ConsumerRunConfig, 'eachBatch' | 'eachMessage'>;
  subscribe?: Omit<ConsumerSubscribeTopics, 'topics'>;
  producer?: ProducerConfig;
  send?: Omit<ProducerRecord, 'topic' | 'messages'>;
}

/**
 * The options of a Kafka server or client that runs on `@platformatic/kafka`.
 * Offsets and timestamps are bigint values.
 *
 * @publicApi
 */
export interface PlatformaticKafkaTransportOptions extends KafkaTransportOptions {
  /**
   * The client library to run on.
   */
  driver: 'platformatic';
  /**
   * Options shared by the consumer and the producer. `bootstrapBrokers`
   * defaults to `["localhost:9092"]`.
   */
  client?: Partial<Platformatic.BaseOptions>;
  consumer?: Partial<Platformatic.ConsumerOwnOptions>;
  /**
   * Options of the loop that hands the messages to the handlers.
   */
  run?: {
    /**
     * Whether the offset of a message is committed once its handler has
     * settled. Without it, commit the offsets through the consumer.
     * @default true
     */
    autoCommit?: boolean;
  };
  /**
   * The consumer starts from the committed offsets. `fallbackMode`, for a
   * partition without a committed offset, defaults to `'latest'`. Set it to
   * `'duration'`, together with `fallbackDuration` in milliseconds, to start
   * such a partition that long back.
   */
  subscribe?: Pick<
    Platformatic.StreamOptions,
    'fallbackMode' | 'fallbackDuration'
  >;
  /**
   * Options of the producer: how it batches messages (`linger`...), and the
   * defaults of every send.
   */
  producer?: Platformatic.ProducerOwnOptions;
  /** Options of each send, over those of the producer. */
  send?: Platformatic.ProduceOptions;
}

/**
 * The options of the Kafka transport. They default to those of kafkajs:
 * `KafkaOptions<'platformatic'>` types them for `@platformatic/kafka`. The two
 * are not a union, which would leave the callbacks of kafkajs options
 * untyped.
 *
 * @publicApi
 */
export interface KafkaOptions<TDriver extends KafkaDriver = 'kafkajs'> {
  transport?: Transport.KAFKA;
  options?: TDriver extends 'platformatic'
    ? PlatformaticKafkaTransportOptions
    : KafkajsTransportOptions;
}
