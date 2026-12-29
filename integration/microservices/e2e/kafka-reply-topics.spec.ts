import { ClientKafka, ServerKafka } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { logLevel } from 'kafkajs';
import { firstValueFrom } from 'rxjs';

// Kafka suites are otherwise skipped in CI because the broker is unreliable
// there. Set KAFKA_BROKER=localhost:9092 to run this against a broker that
// creates topics automatically, as it does by default.
describe.skipIf(!process.env.KAFKA_BROKER)('Kafka reply topics', () => {
  it('lets a new version use a new pattern while the old version is running', async () => {
    const id = randomUUID();
    const oldPattern = `old-pattern-${id}`;
    const newPattern = `new-pattern-${id}`;
    const options = {
      client: {
        brokers: [process.env.KAFKA_BROKER ?? 'localhost:9092'],
        logLevel: logLevel.NOTHING,
      },
      consumer: { groupId: id },
    };
    const server = new ServerKafka(options);
    server.addHandler(newPattern, async data => `${data} world`);
    const oldVersion = new ClientKafka(options);
    oldVersion.subscribeToResponseOf(oldPattern);
    const newVersion = new ClientKafka(options);
    newVersion.subscribeToResponseOf(oldPattern);
    newVersion.subscribeToResponseOf(newPattern);
    try {
      await new Promise<void>((resolve, reject) => {
        void server.listen(error => (error ? reject(error) : resolve()));
      });
      await oldVersion.connect();
      await newVersion.connect();

      await expect(
        firstValueFrom(newVersion.send(newPattern, 'hello')),
      ).resolves.toBe('hello world');
    } finally {
      await Promise.all([
        newVersion.close(),
        oldVersion.close(),
        server.close(),
      ]);
    }
  });
});
