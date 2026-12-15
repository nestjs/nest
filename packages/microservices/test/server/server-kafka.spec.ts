import { Logger } from '@nestjs/common';
import { AssertionError, expect } from 'chai';
import { concat, of, Subject } from 'rxjs';
import * as sinon from 'sinon';
import { NO_MESSAGE_HANDLER } from '../../constants';
import { KafkaContext } from '../../ctx-host';
import { KafkaHeaders } from '../../enums';
import { InvalidPacketIdException } from '../../errors/invalid-packet-id.exception';
import { MaxPacketLengthExceededException } from '../../errors/max-packet-length-exceeded.exception';
import { KafkaRetriableException } from '../../exceptions';
import {
  EachMessagePayload,
  KafkaMessage,
} from '../../external/kafka.interface';
import { ServerKafka } from '../../server';
import { objectToMap } from './utils/object-to-map';

class NoopLogger extends Logger {
  log(message: any, context?: string): void {}
  error(message: any, trace?: string, context?: string): void {}
  warn(message: any, context?: string): void {}
}

describe('ServerKafka', () => {
  const topic = 'test.topic';
  const replyTopic = 'test.topic.reply';
  const replyPartition = '0';
  const correlationId = '696fa0a9-1827-4e59-baef-f3628173fe4f';
  const key = '1';
  const timestamp = new Date().toISOString();
  const messageValue = 'test-message';
  const heartbeat = async () => {};
  const pause = () => () => {};

  const eventMessage: KafkaMessage = {
    key: Buffer.from(key),
    offset: '0',
    size: messageValue.length,
    value: Buffer.from(messageValue),
    timestamp,
    attributes: 1,
  };
  const eventPayload: EachMessagePayload = {
    topic,
    partition: 0,
    message: Object.assign(
      {
        headers: {},
      },
      eventMessage,
    ),
    heartbeat,
    pause,
  };

  const eventWithCorrelationIdPayload: EachMessagePayload = {
    topic,
    partition: 0,
    message: Object.assign(
      {
        headers: {
          [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
        },
      },
      eventMessage,
    ),
    heartbeat,
    pause,
  };

  const message: KafkaMessage = Object.assign(
    {
      headers: {
        [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
        [KafkaHeaders.REPLY_TOPIC]: Buffer.from(replyTopic),
        [KafkaHeaders.REPLY_PARTITION]: Buffer.from(replyPartition),
      },
    },
    eventMessage,
  );
  const payload: EachMessagePayload = {
    topic,
    partition: 0,
    message,
    heartbeat,
    pause,
  };

  let server: ServerKafka;
  let untypedServer: any;
  let callback: sinon.SinonSpy;
  let bindEventsStub: sinon.SinonStub;
  let connect: sinon.SinonSpy;
  let subscribe: sinon.SinonSpy;
  let run: sinon.SinonSpy;
  let send: sinon.SinonSpy;
  let on: sinon.SinonSpy;
  let consumerStub: sinon.SinonStub;
  let producerStub: sinon.SinonStub;
  let client: any;

  beforeEach(() => {
    server = new ServerKafka({});
    untypedServer = server as any;

    callback = sinon.spy();
    connect = sinon.spy();
    subscribe = sinon.spy();
    run = sinon.spy();
    send = sinon.spy();
    on = sinon.spy();

    consumerStub = sinon.stub(server as any, 'consumer').callsFake(() => {
      return {
        connect,
        subscribe,
        run,
        on,
        events: {
          GROUP_JOIN: 'consumer.group_join',
          HEARTBEAT: 'consumer.heartbeat',
          COMMIT_OFFSETS: 'consumer.commit_offsets',
          FETCH_START: 'consumer.fetch_start',
          FETCH: 'consumer.fetch',
          START_BATCH_PROCESS: 'consumer.start_batch_process',
          END_BATCH_PROCESS: 'consumer.end_batch_process',
          CONNECT: 'consumer.connect',
          DISCONNECT: 'consumer.disconnect',
          STOP: 'consumer.stop',
          CRASH: 'consumer.crash',
          REBALANCING: 'consumer.rebalancing',
          RECEIVED_UNSUBSCRIBED_TOPICS: 'consumer.received_unsubscribed_topics',
          REQUEST: 'consumer.network.request',
          REQUEST_TIMEOUT: 'consumer.network.request_timeout',
          REQUEST_QUEUE_SIZE: 'consumer.network.request_queue_size',
        },
      };
    });
    producerStub = sinon.stub(server as any, 'producer').callsFake(() => {
      return {
        connect,
        send,
        on,
        events: {
          CONNECT: 'producer.connect',
          DISCONNECT: 'producer.disconnect',
          REQUEST: 'producer.network.request',
          REQUEST_TIMEOUT: 'producer.network.request_timeout',
          REQUEST_QUEUE_SIZE: 'producer.network.request_queue_size',
        },
      };
    });
    client = {
      consumer: consumerStub,
      producer: producerStub,
    };
    sinon.stub(server, 'createClient').callsFake(() => client);

    untypedServer = server as any;
  });

  describe('listen', () => {
    it('should call "bindEvents"', async () => {
      bindEventsStub = sinon
        .stub(server, 'bindEvents')
        .callsFake(() => ({}) as any);

      await server.listen(() => {});
      expect(bindEventsStub.called).to.be.true;
    });
    it('should call callback', async () => {
      await server.listen(callback);
      expect(callback.called).to.be.true;
    });
    describe('when "start" throws an exception', () => {
      it('should call callback with a thrown error as an argument', async () => {
        const error = new Error('random error');

        const callbackSpy = sinon.spy();
        sinon.stub(server, 'start').callsFake(() => {
          throw error;
        });
        await server.listen(callbackSpy);
        expect(callbackSpy.calledWith(error)).to.be.true;
      });
    });
  });

  describe('close', () => {
    const consumer = { disconnect: sinon.spy() };
    const producer = { disconnect: sinon.spy() };
    beforeEach(() => {
      untypedServer.consumer = consumer;
      untypedServer.producer = producer;
    });
    it('should close server', async () => {
      await server.close();

      expect(consumer.disconnect.calledOnce).to.be.true;
      expect(producer.disconnect.calledOnce).to.be.true;
      expect(untypedServer.consumer).to.be.null;
      expect(untypedServer.producer).to.be.null;
      expect(untypedServer.client).to.be.null;
    });
  });

  describe('bindEvents', () => {
    it('should not call subscribe nor run on consumer when there are no messageHandlers', async () => {
      untypedServer.logger = new NoopLogger();
      await server.listen(callback);
      await server.bindEvents(untypedServer.consumer);
      expect(subscribe.called).to.be.false;
      expect(run.called).to.be.true;
      expect(connect.called).to.be.true;
    });
    it('should call subscribe and run on consumer when there are messageHandlers', async () => {
      untypedServer.logger = new NoopLogger();
      await server.listen(callback);

      const pattern = 'test';
      const handler = sinon.spy();
      untypedServer.messageHandlers = objectToMap({
        [pattern]: handler,
      });

      await server.bindEvents(untypedServer.consumer);

      expect(subscribe.called).to.be.true;
      expect(
        subscribe.calledWith({
          topics: [pattern],
        }),
      ).to.be.true;

      expect(run.called).to.be.true;
      expect(connect.called).to.be.true;
    });
    it('should call subscribe with options and run on consumer when there are messageHandlers', async () => {
      untypedServer.logger = new NoopLogger();
      untypedServer.options.subscribe = {};
      untypedServer.options.subscribe.fromBeginning = true;
      await server.listen(callback);

      const pattern = 'test';
      const handler = sinon.spy();
      untypedServer.messageHandlers = objectToMap({
        [pattern]: handler,
      });

      await server.bindEvents(untypedServer.consumer);

      expect(subscribe.called).to.be.true;
      expect(
        subscribe.calledWith({
          topics: [pattern],
          fromBeginning: true,
        }),
      ).to.be.true;

      expect(run.called).to.be.true;
      expect(connect.called).to.be.true;
    });
    it('should pass run options with partitionsConsumedConcurrently to consumer.run()', async () => {
      untypedServer.logger = new NoopLogger();
      untypedServer.options.run = {
        partitionsConsumedConcurrently: 5,
      };
      await server.listen(callback);
      await server.bindEvents(untypedServer.consumer);

      expect(run.called).to.be.true;
      expect(run.firstCall.args[0]).to.include({
        partitionsConsumedConcurrently: 5,
      });
      expect(run.firstCall.args[0]).to.have.property('eachMessage');
    });
    it('should pass multiple run options to consumer.run()', async () => {
      untypedServer.logger = new NoopLogger();
      untypedServer.options.run = {
        partitionsConsumedConcurrently: 3,
        autoCommit: false,
        autoCommitInterval: 5000,
      };
      await server.listen(callback);
      await server.bindEvents(untypedServer.consumer);

      expect(run.called).to.be.true;
      const callArg = run.firstCall.args[0];
      expect(callArg).to.include({
        partitionsConsumedConcurrently: 3,
        autoCommit: false,
        autoCommitInterval: 5000,
      });
      expect(callArg).to.have.property('eachMessage');
    });
  });

  describe('getMessageHandler', () => {
    it(`should return function`, () => {
      expect(typeof server.getMessageHandler()).to.be.eql('function');
    });
    describe('handler', () => {
      it('should call "handleMessage"', async () => {
        const handleMessageStub = sinon
          .stub(server, 'handleMessage')
          .callsFake(() => null!);
        await server.getMessageHandler()(null!);
        expect(handleMessageStub.called).to.be.true;
      });

      const rejectionOf = (promise: Promise<unknown>) =>
        promise.then(
          () => {
            throw new Error('Expected the handler to reject');
          },
          err => err,
        );

      it('should reject with what "handleMessage" rejects with', async () => {
        const error = new Error('handler failed');
        sinon.stub(server, 'handleMessage').rejects(error);

        expect(await rejectionOf(server.getMessageHandler()(null!))).to.equal(
          error,
        );
      });

      it('should reject with a "KafkaRetriableException" as it is', async () => {
        const error = new KafkaRetriableException('retriable');
        sinon.stub(server, 'handleMessage').rejects(error);

        expect(await rejectionOf(server.getMessageHandler()(null!))).to.equal(
          error,
        );
      });

      it('should reject with what is not an error as it is', async () => {
        const error = { status: 'error', message: 'Internal server error' };
        sinon
          .stub(server, 'handleMessage')
          .callsFake(() => Promise.reject(error));

        expect(await rejectionOf(server.getMessageHandler()(null!))).to.equal(
          error,
        );
      });

      // kafkajs does not retry these, and leaves the consumer stopped
      [TypeError, RangeError, ReferenceError, SyntaxError].forEach(
        ErrorType => {
          it(`should reject with an error kafkajs retries when "handleMessage" rejects with a ${ErrorType.name}`, async () => {
            const error = new ErrorType('handler failed');
            sinon.stub(server, 'handleMessage').rejects(error);

            const rejection = await rejectionOf(
              server.getMessageHandler()(null!),
            );

            expect(rejection).to.be.instanceOf(Error);
            expect(rejection.name).to.equal('Error');
            expect(rejection.message).to.equal('handler failed');
            expect(rejection.stack).to.equal(error.stack);
            expect(rejection.cause).to.equal(error);
          });
        },
      );

      it('should reject with an error kafkajs retries when an event handler fails with a TypeError', async () => {
        // What a filter written for HTTP throws when given the RPC context
        const error = new TypeError('response.status is not a function');
        untypedServer.messageHandlers = objectToMap({
          [topic]: Object.assign(
            async () => {
              throw error;
            },
            { isEventHandler: true },
          ),
        });

        const rejection = await rejectionOf(
          server.getMessageHandler()(eventPayload),
        );

        expect(rejection.name).to.equal('Error');
        expect(rejection.message).to.equal(error.message);
        expect(rejection.cause).to.equal(error);
      });
    });
  });

  describe('getPublisher', () => {
    const context = new KafkaContext([] as any);
    let sendMessageStub: sinon.SinonStub;
    let publisher;

    beforeEach(() => {
      publisher = server.getPublisher(
        replyTopic,
        replyPartition,
        correlationId,
        context,
      );
      sendMessageStub = sinon
        .stub(server, 'sendMessage')
        .callsFake(async () => []);
    });
    it(`should return function`, () => {
      expect(
        typeof server.getPublisher(null!, null!, correlationId, context),
      ).to.be.eql('function');
    });
    it(`should call "publish" with expected arguments`, () => {
      const data = {
        id: 'uuid',
        value: 'string',
      };
      publisher(data);

      expect(
        sendMessageStub.calledWith(
          data,
          replyTopic,
          replyPartition,
          correlationId,
        ),
      ).to.be.true;
    });
    it('should not hold the context while a reply is pending', () => {
      // It holds the decoded request
      publisher({ id: 'uuid' });

      expect(sendMessageStub.firstCall.args[4]).to.be.undefined;
    });
    it('should pass the context on when there is a processing end hook', () => {
      server.setOnProcessingEndHook(() => {});
      void server.getPublisher(
        replyTopic,
        replyPartition,
        correlationId,
        context,
      )({ id: 'uuid' });

      expect(sendMessageStub.firstCall.args[4]).to.equal(context);
    });
  });

  describe('handleMessage', () => {
    let getPublisherSpy: sinon.SinonSpy;

    beforeEach(() => {
      sinon.stub(server, 'sendMessage').callsFake(async () => []);
      getPublisherSpy = sinon.spy();

      sinon.stub(server, 'getPublisher').callsFake(() => getPublisherSpy);
    });

    it('should call "handleEvent" if correlation identifier is not present', async () => {
      const handleEventSpy = sinon.spy(server, 'handleEvent');
      await server.handleMessage(eventPayload);
      expect(handleEventSpy.called).to.be.true;
    });

    it('should call "handleEvent" if correlation identifier is present but the reply topic is not present', async () => {
      const handleEventSpy = sinon.spy(server, 'handleEvent');
      await server.handleMessage(eventWithCorrelationIdPayload);
      expect(handleEventSpy.called).to.be.true;
    });

    it('should call event handler when "handleEvent" is called', async () => {
      const messageHandler = sinon.mock();
      const context = { test: true } as any;
      const messageData = 'some data';
      sinon.stub(server, 'getHandlerByPattern').callsFake(() => messageHandler);

      await server.handleEvent(
        topic,
        { data: messageData, pattern: topic },
        context,
      );
      expect(messageHandler.calledWith(messageData, context)).to.be.true;
    });

    it('should not catch error thrown by event handler as part of "handleEvent"', async () => {
      const error = new Error('handler error');
      const messageHandler = sinon.mock().throwsException(error);
      sinon.stub(server, 'getHandlerByPattern').callsFake(() => messageHandler);

      try {
        await server.handleEvent(
          topic,
          { data: 'some data', pattern: topic },
          {} as any,
        );

        // code should not be executed
        expect(true).to.be.false;
      } catch (e) {
        if (e instanceof AssertionError) {
          throw e;
        }
        expect(e).to.be.eq(error);
      }
    });

    it('should call "handleEvent" if correlation identifier and reply topic are present but the handler is of type eventHandler', async () => {
      const handler = sinon.spy();
      (handler as any).isEventHandler = true;
      untypedServer.messageHandlers = objectToMap({
        [topic]: handler,
      });
      const handleEventSpy = sinon.spy(server, 'handleEvent');
      await server.handleMessage(payload);
      expect(handleEventSpy.called).to.be.true;
    });

    it('should NOT call "handleEvent" if correlation identifier and reply topic are present but the handler is not of type eventHandler', async () => {
      const handler = sinon.spy();
      (handler as any).isEventHandler = false;
      untypedServer.messageHandlers = objectToMap({
        [topic]: handler,
      });
      const handleEventSpy = sinon.spy(server, 'handleEvent');
      await server.handleMessage(payload);
      expect(handleEventSpy.called).to.be.false;
    });

    it(`should publish NO_MESSAGE_HANDLER if pattern not exists in messageHandlers object`, async () => {
      await server.handleMessage(payload);
      expect(
        getPublisherSpy.calledWith({
          id: payload.message.headers![KafkaHeaders.CORRELATION_ID]!.toString(),
          err: NO_MESSAGE_HANDLER,
        }),
      ).to.be.true;
    });

    it(`should call handler with expected arguments`, async () => {
      const handler = sinon.spy();
      untypedServer.messageHandlers = objectToMap({
        [topic]: handler,
      });

      await server.handleMessage(payload);
      expect(handler.called).to.be.true;
    });

    it('should log and skip a message that the parser rejects', async () => {
      untypedServer.parser = {
        parse: () => {
          throw new MaxPacketLengthExceededException(17);
        },
      };
      const handler = sinon.spy();
      untypedServer.messageHandlers = objectToMap({
        [topic]: handler,
      });
      const loggerErrorStub = sinon.stub(untypedServer.logger, 'error');

      // A rejection would make kafkajs redeliver the message
      expect(await server.handleMessage(payload)).to.be.undefined;

      expect(loggerErrorStub.calledOnce).to.be.true;
      expect(handler.called).to.be.false;
      expect(getPublisherSpy.called).to.be.false;
    });

    describe('when the reply topic is not a valid topic name', () => {
      const withReplyTopic = (
        replyTopicHeader: string,
      ): EachMessagePayload => ({
        ...payload,
        message: {
          ...message,
          headers: {
            ...message.headers,
            [KafkaHeaders.REPLY_TOPIC]: Buffer.from(replyTopicHeader),
          },
        } as KafkaMessage,
      });
      let loggerErrorStub: sinon.SinonStub;

      beforeEach(() => {
        loggerErrorStub = sinon.stub(untypedServer.logger, 'error');
      });

      [
        ['an object', '{}'],
        ['an array', '["test.topic.reply"]'],
        ['a schema payload', '\0test.topic.reply'],
        ['too long', 'a'.repeat(250)],
        ['made of illegal characters', 'test topic/reply'],
      ].forEach(([description, replyTopicHeader]) => {
        it(`should log an error and not run the handler if it is ${description}`, async () => {
          const handler = sinon.spy();
          untypedServer.messageHandlers = objectToMap({
            [topic]: handler,
          });
          const handleEventSpy = sinon.spy(server, 'handleEvent');

          await server.handleMessage(withReplyTopic(replyTopicHeader));

          expect(loggerErrorStub.calledOnce).to.be.true;
          expect(handler.called).to.be.false;
          expect(handleEventSpy.called).to.be.false;
          expect(getPublisherSpy.called).to.be.false;
        });
      });

      it('should not publish NO_MESSAGE_HANDLER', async () => {
        await server.handleMessage(withReplyTopic('{}'));

        expect(loggerErrorStub.calledOnce).to.be.true;
        expect(getPublisherSpy.called).to.be.false;
      });
    });

    describe('when the reply topic is one the server does not reply on', () => {
      const withReplyTopic = (
        replyTopicHeader: string,
      ): EachMessagePayload => ({
        ...payload,
        message: {
          ...message,
          headers: {
            ...message.headers,
            [KafkaHeaders.REPLY_TOPIC]: Buffer.from(replyTopicHeader),
          },
        } as KafkaMessage,
      });
      let loggerErrorStub: sinon.SinonStub;
      let getPublisher: sinon.SinonStub;
      let handler: sinon.SinonSpy;
      let otherHandler: sinon.SinonSpy;

      beforeEach(() => {
        loggerErrorStub = sinon.stub(untypedServer.logger, 'error');
        getPublisher = server.getPublisher as sinon.SinonStub;
        handler = sinon.spy();
        otherHandler = sinon.spy();
        untypedServer.messageHandlers = objectToMap({
          [topic]: handler,
          'other.topic': otherHandler,
        });
      });

      const expectDropped = () => {
        expect(loggerErrorStub.calledOnce).to.be.true;
        expect(handler.called).to.be.false;
        expect(otherHandler.called).to.be.false;
        expect(getPublisher.called).to.be.false;
      };

      // kafkajs keeps state per topic in plain objects
      ['__proto__', 'constructor', 'toString', 'hasOwnProperty'].forEach(
        replyTopicHeader => {
          it(`should log an error and not run the handler if it is "${replyTopicHeader}"`, async () => {
            await server.handleMessage(withReplyTopic(replyTopicHeader));

            expectDropped();
          });
        },
      );

      [
        ['the topic of the request', topic],
        ['another topic the server has a handler for', 'other.topic'],
      ].forEach(([description, replyTopicHeader]) => {
        it(`should log an error and not run the handler if it is ${description}`, async () => {
          await server.handleMessage(withReplyTopic(replyTopicHeader));

          expectDropped();
        });
      });

      it('should not publish NO_MESSAGE_HANDLER', async () => {
        untypedServer.messageHandlers = objectToMap({
          'other.topic': otherHandler,
        });

        await server.handleMessage(withReplyTopic('other.topic'));

        expect(loggerErrorStub.calledOnce).to.be.true;
        expect(getPublisherSpy.called).to.be.false;
      });

      it('should reply on a topic the server has no handler for, as a renamed reply topic is', async () => {
        await server.handleMessage(withReplyTopic(`replies.${topic}`));

        expect(loggerErrorStub.called).to.be.false;
        expect(handler.called).to.be.true;
        expect(
          getPublisher.calledWith(
            `replies.${topic}`,
            replyPartition,
            correlationId,
            sinon.match.instanceOf(KafkaContext),
          ),
        ).to.be.true;
      });

      it('should still pass the message to an event handler', async () => {
        const eventHandler = Object.assign(sinon.spy(), {
          isEventHandler: true,
        });
        untypedServer.messageHandlers = objectToMap({ [topic]: eventHandler });

        await server.handleMessage(withReplyTopic('__proto__'));

        expect(loggerErrorStub.called).to.be.false;
        expect(eventHandler.called).to.be.true;
      });
    });

    describe('when the correlation id is longer than a request id may be', () => {
      const withCorrelationId = (
        correlationIdHeader: string,
      ): EachMessagePayload => ({
        ...payload,
        message: {
          ...message,
          headers: {
            ...message.headers,
            [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationIdHeader),
          },
        } as KafkaMessage,
      });
      let loggerErrorStub: sinon.SinonStub;
      let getPublisher: sinon.SinonStub;

      beforeEach(() => {
        loggerErrorStub = sinon.stub(untypedServer.logger, 'error');
        getPublisher = server.getPublisher as sinon.SinonStub;
      });

      it('should log an error and not run the handler', async () => {
        const handler = sinon.spy();
        untypedServer.messageHandlers = objectToMap({ [topic]: handler });
        const handleEventSpy = sinon.spy(server, 'handleEvent');

        // A rejection would make kafkajs redeliver the message
        expect(await server.handleMessage(withCorrelationId('a'.repeat(257))))
          .to.be.undefined;

        expect(loggerErrorStub.calledOnce).to.be.true;
        expect(loggerErrorStub.firstCall.args[0]).to.include(
          new InvalidPacketIdException(256).message,
        );
        expect(handler.called).to.be.false;
        expect(handleEventSpy.called).to.be.false;
        expect(getPublisher.called).to.be.false;
      });

      it('should not publish NO_MESSAGE_HANDLER', async () => {
        await server.handleMessage(withCorrelationId('a'.repeat(257)));

        expect(loggerErrorStub.calledOnce).to.be.true;
        expect(getPublisher.called).to.be.false;
        expect(getPublisherSpy.called).to.be.false;
      });

      it('should answer a request whose correlation id is at the limit', async () => {
        const handler = sinon.spy();
        untypedServer.messageHandlers = objectToMap({ [topic]: handler });

        await server.handleMessage(withCorrelationId('a'.repeat(256)));

        expect(loggerErrorStub.called).to.be.false;
        expect(handler.called).to.be.true;
        expect(
          getPublisher.calledWith(
            replyTopic,
            replyPartition,
            'a'.repeat(256),
            sinon.match.instanceOf(KafkaContext),
          ),
        ).to.be.true;
      });

      it('should still pass the message to an event handler', async () => {
        const handler = Object.assign(sinon.spy(), { isEventHandler: true });
        untypedServer.messageHandlers = objectToMap({ [topic]: handler });

        await server.handleMessage(withCorrelationId('a'.repeat(257)));

        expect(loggerErrorStub.called).to.be.false;
        expect(handler.called).to.be.true;
        expect(getPublisher.called).to.be.false;
      });
    });

    describe('when the handler returns a stream', () => {
      const flushPublishes = () =>
        new Promise(resolve => setImmediate(resolve));
      const bindHandler = (handler: (...args: any[]) => any) => {
        untypedServer.messageHandlers = objectToMap({ [topic]: handler });
      };

      it('should reply with what a stream emits before and after its first response, in order', async () => {
        const later$ = new Subject<string>();
        bindHandler(() => concat(of('first', 'second'), later$));

        await server.handleMessage(payload);
        later$.next('third');
        await flushPublishes();
        later$.next('fourth');
        later$.complete();
        await flushPublishes();

        const replies = getPublisherSpy.getCalls().map(call => call.args[0]);
        expect(replies.map(reply => reply.response)).to.deep.equal([
          'first',
          'second',
          'third',
          'fourth',
        ]);
        expect(replies[3].isDisposed).to.be.true;
      });

      it('should reply with the error of a stream that fails after its first response', async () => {
        const later$ = new Subject<string>();
        bindHandler(() => concat(of('first'), later$));

        await server.handleMessage(payload);
        later$.error('failed');
        await flushPublishes();

        expect(getPublisherSpy.callCount).to.equal(2);
        expect(getPublisherSpy.firstCall.args[0]).to.deep.equal({
          response: 'first',
        });
        expect(getPublisherSpy.secondCall.args[0]).to.deep.equal({
          err: 'failed',
          isDisposed: true,
        });
      });

      it('should not keep the responses of a stream once they have been passed on', async () => {
        const later$ = new Subject<string>();
        const sendSpy = sinon.spy(server, 'send');
        bindHandler(() => concat(of('first'), later$));

        await server.handleMessage(payload);
        later$.next('second');
        await flushPublishes();
        expect(getPublisherSpy.callCount).to.equal(2);

        // Whatever the reply stream still held would be replayed to a new
        // subscriber. The stream is still open, so all of a long one would be.
        const [stream$] = sendSpy.firstCall.args;
        const replayed = sinon.spy();
        stream$.subscribe(replayed).unsubscribe();
        expect(replayed.called).to.be.false;
      });
    });

    it('should reply with the correlation id as text', async () => {
      const jsonCorrelationId = '{"length":200000000}';
      untypedServer.messageHandlers = objectToMap({
        [topic]: sinon.spy(),
      });

      await server.handleMessage({
        ...payload,
        message: {
          ...message,
          headers: {
            ...message.headers,
            [KafkaHeaders.CORRELATION_ID]: Buffer.from(jsonCorrelationId),
          },
        } as KafkaMessage,
      });

      expect(
        (server.getPublisher as sinon.SinonStub).calledWith(
          replyTopic,
          replyPartition,
          jsonCorrelationId,
          sinon.match.instanceOf(KafkaContext),
        ),
      ).to.be.true;
    });
  });

  describe('sendMessage', () => {
    const context = new KafkaContext([] as any);
    let sendSpy: sinon.SinonSpy;

    beforeEach(() => {
      sendSpy = sinon.stub().callsFake(() => Promise.resolve());
      sinon.stub(server as any, 'producer').value({
        send: sendSpy,
      });
    });

    it('should send message', async () => {
      await server.sendMessage(
        {
          id: correlationId,
          response: messageValue,
        },
        replyTopic,
        replyPartition,
        correlationId,
        context,
      );

      expect(
        sendSpy.calledWith({
          topic: replyTopic,
          messages: [
            {
              partition: parseFloat(replyPartition),
              value: messageValue,
              headers: {
                [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
              },
            },
          ],
        }),
      ).to.be.true;
    });
    it('should not send the headers that ask for a reply', async () => {
      // As a handler that returns what it received replies
      await server.sendMessage(
        {
          id: correlationId,
          response: {
            value: messageValue,
            headers: {
              [KafkaHeaders.REPLY_TOPIC]: 'other.topic',
              [KafkaHeaders.REPLY_PARTITION]: '3',
              'x-origin': 'request',
            },
          },
        },
        replyTopic,
        replyPartition,
        correlationId,
        context,
      );

      const [reply] = sendSpy.firstCall.args[0].messages;
      expect(reply.headers).to.deep.equal({
        'x-origin': 'request',
        [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
      });
      expect(reply.partition).to.equal(parseFloat(replyPartition));
    });
    it('should send message without reply partition', async () => {
      await server.sendMessage(
        {
          id: correlationId,
          response: messageValue,
        },
        replyTopic,
        undefined,
        correlationId,
        context,
      );

      expect(
        sendSpy.calledWith({
          topic: replyTopic,
          messages: [
            {
              value: messageValue,
              headers: {
                [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
              },
            },
          ],
        }),
      ).to.be.true;
    });
    it('should send error message', async () => {
      await server.sendMessage(
        {
          id: correlationId,
          err: NO_MESSAGE_HANDLER,
        },
        replyTopic,
        replyPartition,
        correlationId,
        context,
      );

      expect(
        sendSpy.calledWith({
          topic: replyTopic,
          messages: [
            {
              value: null,
              partition: parseFloat(replyPartition),
              headers: {
                [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
                [KafkaHeaders.NEST_ERR]: Buffer.from(NO_MESSAGE_HANDLER),
              },
            },
          ],
        }),
      ).to.be.true;
    });
    it('should send `isDisposed` message', async () => {
      await server.sendMessage(
        {
          id: correlationId,
          isDisposed: true,
        },
        replyTopic,
        replyPartition,
        correlationId,
        context,
      );

      expect(
        sendSpy.calledWith({
          topic: replyTopic,
          messages: [
            {
              value: null,
              partition: parseFloat(replyPartition),
              headers: {
                [KafkaHeaders.CORRELATION_ID]: Buffer.from(correlationId),
                [KafkaHeaders.NEST_IS_DISPOSED]: Buffer.alloc(1),
              },
            },
          ],
        }),
      ).to.be.true;
    });
  });

  describe('createClient', () => {
    it('should accept a custom logCreator in client options', () => {
      const logCreatorSpy = sinon.spy(() => 'test');
      const logCreator = () => logCreatorSpy;

      server = new ServerKafka({
        client: {
          brokers: [],
          logCreator,
        },
      });

      const logger = server.createClient().logger();

      logger.info({ namespace: '', level: 1, log: 'test' });

      expect(logCreatorSpy.called).to.be.true;
    });
  });
});
