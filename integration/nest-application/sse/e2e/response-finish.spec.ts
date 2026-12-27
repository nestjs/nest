import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { once } from 'events';
import { Agent, get } from 'http';
import { json } from 'stream/consumers';
import { AppModule } from '../src/app.module.js';

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
  ['Node', () => new NodeAdapter()],
] as const;

it.each(adapters)(
  'stops the SSE producer when the response ends on a kept-alive connection (%s)',
  async (_name, createAdapter) => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication(createAdapter());
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      await app.listen(0);
      const url = `${await app.getUrl()}/sse/signal/streaming`;
      const incoming = once(app.getHttpServer(), 'request');
      const request = get(url, { agent });
      const [stream] = await once(request, 'response');
      const [, response] = await incoming;

      // End the response from the server while the producer is still running.
      const ended = once(stream, 'end');
      response.end();
      stream.resume();
      await ended;

      const stats = get(`${url}/stats`, { agent });
      const [reply] = await once(stats, 'response');
      expect(stats.reusedSocket).toBe(true);
      expect(await json(reply)).toEqual({
        subscriptionsStarted: 1,
        abortsObserved: 1,
        teardownsObserved: 1,
      });
    } finally {
      agent.destroy();
      await app.close();
    }
  },
);
