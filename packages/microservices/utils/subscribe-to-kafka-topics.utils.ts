import type {
  Consumer,
  ConsumerSubscribeTopics,
} from '../external/kafka.interface.js';

// The default retry settings of kafkajs, which its producer follows here
const MAX_RETRIES = 5;
const INITIAL_RETRY_DELAY = 300; // ms, doubled on every retry

/**
 * Subscribes the consumer to topics that the broker may have to create first.
 *
 * The metadata request that kafkajs sends makes the broker create the missing
 * topics. In KRaft mode, the only one since Kafka 4.0, the broker answers it
 * with UNKNOWN_TOPIC_OR_PARTITION and has the topics a moment later. The
 * kafkajs producer retries on this error, "consumer.subscribe()" does not.
 */
export async function subscribeToKafkaTopics(
  consumer: Consumer,
  subscription: ConsumerSubscribeTopics,
  options: { allowAutoTopicCreation?: boolean; isClosed: () => boolean },
): Promise<void> {
  const maxRetries = options.allowAutoTopicCreation === false ? 0 : MAX_RETRIES;

  for (let retry = 0; ; retry++) {
    try {
      return await consumer.subscribe(subscription);
    } catch (err) {
      if (err?.type !== 'UNKNOWN_TOPIC_OR_PARTITION' || retry === maxRetries) {
        throw err;
      }
    }
    await new Promise(resolve =>
      setTimeout(resolve, INITIAL_RETRY_DELAY * 2 ** retry),
    );
    // Subscribing would connect the closed consumer again
    if (options.isClosed()) {
      throw new Error('Connection closed');
    }
  }
}
