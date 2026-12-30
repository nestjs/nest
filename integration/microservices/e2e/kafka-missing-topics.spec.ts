import { ClientKafka, ServerKafka } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { logLevel } from 'kafkajs';
import { firstValueFrom } from 'rxjs';

// Kafka suites are otherwise skipped in CI because the broker is unreliable
// there. Set KAFKA_BROKER=localhost:9092 to run this against a broker that
// creates topics automatically, as it does by default.
describe.skipIf(!process.env.KAFKA_BROKER)('Kafka missing topics', () => {
  it('starts and answers a request when the broker has yet to create the topics', async () => {
    const pattern = `missing-topic-${randomUUID()}`;
    const options = {
      client: {
        brokers: [process.env.KAFKA_BROKER ?? 'localhost:9092'],
        logLevel: logLevel.NOTHING,
      },
      consumer: { groupId: pattern },
    };
    const server = new ServerKafka(options);
    const client = new ClientKafka(options);
    server.addHandler(pattern, async data => `${data} world`);
    client.subscribeToResponseOf(pattern);
    try {
      await new Promise<void>((resolve, reject) => {
        void server.listen(error => (error ? reject(error) : resolve()));
      });
      await client.connect();

      await expect(firstValueFrom(client.send(pattern, 'hello'))).resolves.toBe(
        'hello world',
      );
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});
