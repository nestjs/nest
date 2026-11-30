import { Controller, INestMicroservice, Module } from '@nestjs/common';
import {
  ClientRMQ,
  MessagePattern,
  MicroserviceOptions,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { lastValueFrom } from 'rxjs';

// The default matches integration/docker-compose.yml
const RMQ_URL = process.env.RMQ_URL ?? 'amqp://localhost:5672';
// Nothing listens there: with "findServers" set, "urls" must not be dialed
const UNUSED_URL = 'amqp://localhost:1';
const QUEUE = 'find_servers';

@Controller()
class SumController {
  @MessagePattern('sum')
  sum(data: number[]) {
    return data.reduce((a, b) => a + b);
  }
}

@Module({ controllers: [SumController] })
class SumModule {}

describe('RMQ socketOptions.findServers', () => {
  let app: INestMicroservice;
  let client: ClientRMQ;

  const listen = async (findServers?: () => any) => {
    const module = await Test.createTestingModule({
      imports: [SumModule],
    }).compile();
    app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.RMQ,
      options: {
        urls: findServers ? [UNUSED_URL] : [RMQ_URL],
        queue: QUEUE,
        maxConnectionAttempts: 1,
        socketOptions: { findServers },
      },
    });
    await app.listen();
  };
  const sum = (findServers?: () => any) => {
    client = new ClientRMQ({
      urls: findServers ? [UNUSED_URL] : [RMQ_URL],
      queue: QUEUE,
      socketOptions: { findServers },
    });
    return lastValueFrom(client.send<number>('sum', [1, 2, 3]));
  };

  afterEach(async () => {
    await client?.close();
    await app?.close();
  });

  describe('on the server', () => {
    it('connects to the servers that "findServers" returns', async () => {
      await listen(() => RMQ_URL);
      expect(await sum()).toBe(6);
    });

    it('connects to the servers that "findServers" resolves', async () => {
      await listen(() => Promise.resolve([RMQ_URL]));
      expect(await sum()).toBe(6);
    });
  });

  describe('on the client', () => {
    it('connects to the servers that "findServers" returns', async () => {
      await listen();
      expect(await sum(() => [RMQ_URL])).toBe(6);
    });

    it('connects to the servers that "findServers" resolves', async () => {
      await listen();
      expect(await sum(() => Promise.resolve(RMQ_URL))).toBe(6);
    });
  });
});
