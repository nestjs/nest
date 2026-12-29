import { subscribeToKafkaTopics } from '../../utils/subscribe-to-kafka-topics.utils.js';

describe('subscribeToKafkaTopics', () => {
  const subscription = { topics: ['orders.created'] };
  const missingTopicError = Object.assign(
    new Error('This server does not host this topic-partition'),
    { type: 'UNKNOWN_TOPIC_OR_PARTITION' },
  );
  const isClosed = () => false;
  let subscribe: ReturnType<typeof vi.fn>;
  let consumer: any;

  beforeEach(() => {
    vi.useFakeTimers();
    subscribe = vi.fn();
    consumer = { subscribe };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should retry until the broker has created the topics', async () => {
    subscribe
      .mockRejectedValueOnce(missingTopicError)
      .mockRejectedValueOnce(missingTopicError);

    const subscribing = subscribeToKafkaTopics(consumer, subscription, {
      isClosed,
    });
    await vi.runAllTimersAsync();
    await subscribing;

    expect(subscribe.mock.calls).toEqual(Array(3).fill([subscription]));
  });

  it('should reject with the error of the broker when the topics do not appear', async () => {
    subscribe.mockRejectedValue(missingTopicError);

    const rejection = expect(
      subscribeToKafkaTopics(consumer, subscription, { isClosed }),
    ).rejects.toBe(missingTopicError);
    await vi.runAllTimersAsync();
    await rejection;

    expect(subscribe).toHaveBeenCalledTimes(6);
  });

  it('should not retry on another error', async () => {
    const error = Object.assign(new Error('Not authorized'), {
      type: 'TOPIC_AUTHORIZATION_FAILED',
    });
    subscribe.mockRejectedValue(error);

    await expect(
      subscribeToKafkaTopics(consumer, subscription, { isClosed }),
    ).rejects.toBe(error);

    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('should not retry when the consumer does not let the broker create topics', async () => {
    subscribe.mockRejectedValue(missingTopicError);

    await expect(
      subscribeToKafkaTopics(consumer, subscription, {
        allowAutoTopicCreation: false,
        isClosed,
      }),
    ).rejects.toBe(missingTopicError);

    expect(subscribe).toHaveBeenCalledOnce();
  });
});
