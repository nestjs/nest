import { Logger } from '@nestjs/common/services/logger.service';
import { isFunction, isNil, isString } from '@nestjs/common/utils/shared.utils';
import { isObservable, lastValueFrom, Observable, Subject } from 'rxjs';
import {
  KAFKA_DEFAULT_BROKER,
  KAFKA_DEFAULT_CLIENT,
  KAFKA_DEFAULT_GROUP,
  NO_EVENT_HANDLER,
  NO_MESSAGE_HANDLER,
} from '../constants';
import { KafkaContext } from '../ctx-host';
import { KafkaRequestDeserializer } from '../deserializers/kafka-request.deserializer';
import { KafkaHeaders, Transport } from '../enums';
import { KafkaStatus } from '../events';
import { KafkaRetriableException } from '../exceptions';
import {
  BrokersFunction,
  Consumer,
  ConsumerConfig,
  EachMessagePayload,
  Kafka,
  KafkaConfig,
  KafkaMessage,
  Message,
  Producer,
  RecordMetadata,
} from '../external/kafka.interface';
import { KafkaLogger, KafkaParser } from '../helpers';
import {
  KafkaOptions,
  OutgoingResponse,
  ReadPacket,
  TransportId,
} from '../interfaces';
import { KafkaRequestSerializer } from '../serializers/kafka-request.serializer';
import { Server } from './server';

// Topic names the broker accepts
const KAFKA_TOPIC_NAME_REGEX = /^[a-zA-Z0-9._-]{1,249}$/;
// The errors kafkajs tells by their name and never retries: a message handler
// that rejects with one of them stops the consumer, which is not restarted
const KAFKA_UNRECOVERABLE_ERRORS = [
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
];

let kafkaPackage: any = {};

/**
 * @publicApi
 */
export class ServerKafka extends Server<never, KafkaStatus> {
  public transportId: TransportId = Transport.KAFKA;

  protected logger = new Logger(ServerKafka.name);
  protected client: Kafka | null = null;
  protected consumer: Consumer | null = null;
  protected producer: Producer | null = null;
  protected parser: KafkaParser | null = null;
  protected brokers: string[] | BrokersFunction;
  protected clientId: string;
  protected groupId: string;

  constructor(protected readonly options: Required<KafkaOptions>['options']) {
    super();

    const clientOptions = this.getOptionsProp(
      this.options,
      'client',
      {} as KafkaConfig,
    );
    const consumerOptions = this.getOptionsProp(
      this.options,
      'consumer',
      {} as ConsumerConfig,
    );
    const postfixId = this.getOptionsProp(this.options, 'postfixId', '-server');

    this.brokers = clientOptions.brokers || [KAFKA_DEFAULT_BROKER];

    // Append a unique id to the clientId and groupId
    // so they don't collide with a microservices client
    this.clientId =
      (clientOptions.clientId || KAFKA_DEFAULT_CLIENT) + postfixId;
    this.groupId = (consumerOptions.groupId || KAFKA_DEFAULT_GROUP) + postfixId;

    kafkaPackage = this.loadPackage('kafkajs', ServerKafka.name, () =>
      require('kafkajs'),
    );

    this.parser = new KafkaParser((options && options.parser) || undefined);

    this.initializeSerializer(options);
    this.initializeDeserializer(options);
  }

  public async listen(
    callback: (err?: unknown, ...optionalParams: unknown[]) => void,
  ): Promise<void> {
    try {
      this.client = this.createClient();
      await this.start(callback);
    } catch (err) {
      callback(err);
    }
  }

  public async close(): Promise<void> {
    this.consumer && (await this.consumer.disconnect());
    this.producer && (await this.producer.disconnect());
    this.consumer = null;
    this.producer = null;
    this.client = null;
  }

  public async start(callback: () => void): Promise<void> {
    const consumerOptions = Object.assign(this.options.consumer || {}, {
      groupId: this.groupId,
    });
    this.consumer = this.client!.consumer(consumerOptions);
    this.producer = this.client!.producer(this.options.producer);
    this.registerConsumerEventListeners();
    this.registerProducerEventListeners();

    await this.consumer.connect();
    await this.producer.connect();
    await this.bindEvents(this.consumer);
    callback();
  }

  protected registerConsumerEventListeners() {
    if (!this.consumer) {
      return;
    }
    this.consumer.on(this.consumer.events.CONNECT, () =>
      this._status$.next(KafkaStatus.CONNECTED),
    );
    this.consumer.on(this.consumer.events.DISCONNECT, () =>
      this._status$.next(KafkaStatus.DISCONNECTED),
    );
    this.consumer.on(this.consumer.events.REBALANCING, () =>
      this._status$.next(KafkaStatus.REBALANCING),
    );
    this.consumer.on(this.consumer.events.STOP, () =>
      this._status$.next(KafkaStatus.STOPPED),
    );
    this.consumer.on(this.consumer.events.CRASH, () =>
      this._status$.next(KafkaStatus.CRASHED),
    );
  }

  protected registerProducerEventListeners() {
    if (!this.producer) {
      return;
    }
    this.producer.on(this.producer.events.CONNECT, () =>
      this._status$.next(KafkaStatus.CONNECTED),
    );
    this.producer.on(this.producer.events.DISCONNECT, () =>
      this._status$.next(KafkaStatus.DISCONNECTED),
    );
  }

  public createClient<T = any>(): T {
    return new kafkaPackage.Kafka(
      Object.assign(
        { logCreator: KafkaLogger.bind(null, this.logger) },
        this.options.client,
        { clientId: this.clientId, brokers: this.brokers },
      ) as KafkaConfig,
    );
  }

  public async bindEvents(consumer: Consumer) {
    const registeredPatterns = [...this.messageHandlers.keys()];
    const consumerSubscribeOptions = this.options.subscribe || {};

    if (registeredPatterns.length > 0) {
      await this.consumer!.subscribe({
        ...consumerSubscribeOptions,
        topics: registeredPatterns,
      });
    }

    const consumerRunOptions = Object.assign(this.options.run || {}, {
      eachMessage: this.getMessageHandler(),
    });
    await consumer.run(consumerRunOptions);
  }

  public getMessageHandler() {
    return async (payload: EachMessagePayload) => {
      try {
        return await this.handleMessage(payload);
      } catch (err) {
        throw this.toRetriableError(err);
      }
    };
  }

  /**
   * Returns what the `eachMessage` callback rejects with when handling a
   * message failed with `err`.
   *
   * kafkajs delivers a message again when its handler rejects, and restarts
   * the consumer once the retries are exhausted, except for the errors it
   * takes for a bug in its own code: one message failing with one of those
   * would leave the consumer stopped, for every topic. An exception filter
   * that throws (as one written for HTTP does when given an RPC context) or
   * that passes on the handler's own error rejects with such an error, so it
   * reaches kafkajs as a plain error with the same message and stack, and the
   * original error as its cause.
   */
  private toRetriableError(err: any): unknown {
    if (!KAFKA_UNRECOVERABLE_ERRORS.includes(err?.name)) {
      return err;
    }
    const retriableError = new Error(err.message);
    // As the "cause" option of the Error constructor sets it
    Object.defineProperty(retriableError, 'cause', {
      value: err,
      writable: true,
      configurable: true,
    });
    retriableError.stack = err.stack;
    return retriableError;
  }

  public getPublisher(
    replyTopic: string,
    replyPartition: string,
    correlationId: string,
    context: KafkaContext,
  ): (data: any) => Promise<RecordMetadata[]> {
    // The context holds the decoded request, which the publisher would keep in
    // memory until the last reply is sent, while kafkajs already hands the
    // next message of the batch to its handler. So it is passed on only when
    // there is a processing end hook to call with it.
    const hookContext = isFunction(this.onProcessingEndHook)
      ? context
      : undefined;
    return (data: any) =>
      this.sendMessage(
        data,
        replyTopic,
        replyPartition,
        correlationId,
        hookContext,
      );
  }

  /**
   * Whether a request may be answered on the reply topic it names. A reply is
   * published with the credentials of this server and has no envelope, so on
   * a topic this server handles it would run that topic's handlers as an
   * event. kafkajs also keeps state per topic in plain objects, which a topic
   * named after an `Object.prototype` property (`__proto__`) reaches through
   * their prototype.
   */
  protected canReplyOn(replyTopic: string): boolean {
    if (replyTopic in {}) {
      return false;
    }
    return !this.getHandlerByPattern(replyTopic);
  }

  public async handleMessage(payload: EachMessagePayload) {
    const channel = payload.topic;
    let rawMessage: KafkaMessage;
    try {
      rawMessage = this.parser!.parse<KafkaMessage>(
        Object.assign(payload.message, {
          topic: payload.topic,
          partition: payload.partition,
        }),
      );
    } catch (err) {
      // A rejection would make kafkajs redeliver the message forever
      return this.logger.error(
        `Message skipped (topic "${channel}", partition ${payload.partition}, offset ${payload.message.offset}): ${err.message}`,
      );
    }
    const headers = rawMessage.headers as unknown as Record<string, any>;
    const correlationId = headers[KafkaHeaders.CORRELATION_ID];
    const replyTopic = headers[KafkaHeaders.REPLY_TOPIC];
    const replyPartition = headers[KafkaHeaders.REPLY_PARTITION];

    const packet = await this.deserializer.deserialize(rawMessage, { channel });
    const kafkaContext = new KafkaContext([
      rawMessage,
      payload.partition,
      payload.topic,
      this.consumer!,
      payload.heartbeat,
      this.producer!,
    ]);
    const handler = this.getHandlerByPattern(packet.pattern);
    // if the correlation id or reply topic is not set
    // then this is an event (events could still have correlation id)
    if (handler?.isEventHandler || !correlationId || !replyTopic) {
      return this.handleEvent(packet.pattern, packet, kafkaContext);
    }
    // The sender picks the correlation id too, and every reply carries a copy
    // of it, so it is held to the limit the other transports put on an id
    try {
      this.assertValidPacketId(correlationId);
    } catch (err) {
      // A rejection would make kafkajs redeliver the message forever
      return this.logger.error(
        `The correlation id of the message is not valid (${err.message}), so it cannot be answered and has been dropped. Message pattern: ${packet.pattern}`,
      );
    }
    // The sender picks the reply topic. kafkajs keeps every topic a producer
    // is asked to send to, so one it cannot encode (such as a name longer
    // than a Kafka string) would fail every later reply of the producer too.
    if (!isString(replyTopic) || !KAFKA_TOPIC_NAME_REGEX.test(replyTopic)) {
      return this.logger.error(
        `The reply topic of the message is not a valid topic name, so it cannot be answered and has been dropped. Message pattern: ${packet.pattern}`,
      );
    }
    if (!this.canReplyOn(replyTopic)) {
      return this.logger.error(
        `The reply topic of the message is one this server does not reply on, so it cannot be answered and has been dropped. Message pattern: ${packet.pattern}`,
      );
    }

    const publish = this.getPublisher(
      replyTopic,
      replyPartition,
      correlationId,
      kafkaContext,
    );

    if (!handler) {
      return publish({
        id: correlationId,
        err: NO_MESSAGE_HANDLER,
      });
    }
    return this.onProcessingStartHook(
      this.transportId,
      kafkaContext,
      async () => {
        const response$ = this.transformToObservable(
          handler(packet.data, kafkaContext),
        );

        const replyStream$ =
          await this.combineStreamsAndThrowIfRetriable(response$);

        this.send(replyStream$, publish);
      },
    );
  }

  public unwrap<T>(): T {
    if (!this.client) {
      throw new Error(
        'Not initialized. Please call the "listen"/"startAllMicroservices" method before accessing the server.',
      );
    }
    return [this.client, this.consumer, this.producer] as T;
  }

  public on<
    EventKey extends string | number | symbol = string | number | symbol,
    EventCallback = any,
  >(event: EventKey, callback: EventCallback) {
    throw new Error('Method is not supported for Kafka server');
  }

  /**
   * Subscribes to the response of a request and settles once it emits or
   * fails. A retriable exception that comes before any value rejects, which
   * makes kafkajs deliver the message again; otherwise it resolves with the
   * stream to reply with.
   *
   * That stream is subscribed to after the response, so it replays what the
   * response emitted until then, once. Later values are only passed on: a
   * long stream is not kept in memory until it completes.
   */
  private combineStreamsAndThrowIfRetriable(response$: Observable<any>) {
    return new Promise<Observable<unknown>>((resolve, reject) => {
      let isPromiseResolved = false;
      let pendingValues: unknown[] | null = [];
      const stream$ = new Subject<unknown>();
      const replyStream$ = new Observable<unknown>(subscriber => {
        const values = pendingValues ?? [];
        // A value emitted while these are replayed is appended to them
        for (let i = 0; i < values.length && !subscriber.closed; i++) {
          subscriber.next(values[i]);
        }
        pendingValues = null;
        // A subject that has failed or completed tells a late subscriber so
        return stream$.subscribe(subscriber);
      });
      const settle = () => {
        if (!isPromiseResolved) {
          isPromiseResolved = true;
          resolve(replyStream$);
        }
      };
      response$.subscribe({
        next: val => {
          if (pendingValues) {
            pendingValues.push(val);
          } else {
            stream$.next(val);
          }
          settle();
        },
        error: err => {
          if (err instanceof KafkaRetriableException && !isPromiseResolved) {
            isPromiseResolved = true;
            reject(err);
          } else {
            settle();
          }
          stream$.error(err);
        },
        complete: () => stream$.complete(),
      });
    });
  }

  public async sendMessage(
    message: OutgoingResponse,
    replyTopic: string,
    replyPartition: string | undefined | null,
    correlationId: string,
    context?: KafkaContext,
  ): Promise<RecordMetadata[]> {
    const outgoingMessage = await this.serializer.serialize(message.response);
    // The headers of a reply can come from the request (as with a handler
    // that returns what it received), and a reply topic among them would make
    // the reply read as a request to whoever consumes it
    delete outgoingMessage.headers?.[KafkaHeaders.REPLY_TOPIC];
    delete outgoingMessage.headers?.[KafkaHeaders.REPLY_PARTITION];
    this.assignReplyPartition(replyPartition, outgoingMessage);
    this.assignCorrelationIdHeader(correlationId, outgoingMessage);
    this.assignErrorHeader(message, outgoingMessage);
    this.assignIsDisposedHeader(message, outgoingMessage);

    const replyMessage = Object.assign(
      {
        topic: replyTopic,
        messages: [outgoingMessage],
      },
      this.options.send || {},
    );
    return this.producer!.send(replyMessage).finally(() => {
      this.onProcessingEndHook?.(this.transportId, context!);
    });
  }

  public assignIsDisposedHeader(
    outgoingResponse: OutgoingResponse,
    outgoingMessage: Message,
  ) {
    if (!outgoingResponse.isDisposed) {
      return;
    }
    outgoingMessage.headers![KafkaHeaders.NEST_IS_DISPOSED] = Buffer.alloc(1);
  }

  public assignErrorHeader(
    outgoingResponse: OutgoingResponse,
    outgoingMessage: Message,
  ) {
    if (!outgoingResponse.err) {
      return;
    }
    const stringifiedError =
      typeof outgoingResponse.err === 'object'
        ? JSON.stringify(outgoingResponse.err)
        : outgoingResponse.err;
    outgoingMessage.headers![KafkaHeaders.NEST_ERR] =
      Buffer.from(stringifiedError);
  }

  public assignCorrelationIdHeader(
    correlationId: string,
    outgoingMessage: Message,
  ) {
    outgoingMessage.headers![KafkaHeaders.CORRELATION_ID] =
      Buffer.from(correlationId);
  }

  public assignReplyPartition(
    replyPartition: string | null | undefined,
    outgoingMessage: Message,
  ) {
    if (isNil(replyPartition)) {
      return;
    }
    outgoingMessage.partition = parseFloat(replyPartition);
  }

  public async handleEvent(
    pattern: string,
    packet: ReadPacket,
    context: KafkaContext,
  ): Promise<any> {
    const handler = this.getHandlerByPattern(pattern);
    if (!handler) {
      return this.logger.error(NO_EVENT_HANDLER`${pattern}`);
    }

    return this.onProcessingStartHook(this.transportId, context, async () => {
      const resultOrStream = await handler(packet.data, context);
      if (isObservable(resultOrStream)) {
        await lastValueFrom(resultOrStream);
        this.onProcessingEndHook?.(this.transportId, context);
      }
    });
  }

  protected initializeSerializer(options: KafkaOptions['options']) {
    this.serializer =
      (options && options.serializer) || new KafkaRequestSerializer();
  }

  protected initializeDeserializer(options: KafkaOptions['options']) {
    this.deserializer = options?.deserializer ?? new KafkaRequestDeserializer();
  }
}
