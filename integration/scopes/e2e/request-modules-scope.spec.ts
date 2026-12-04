import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Agent } from 'node:http';
import request from 'supertest';
import { RequestChainModule } from '../src/request-chain/request-chain.module.js';
import { RequestChainService } from '../src/request-chain/request-chain.service.js';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

describe('Request scope (modules propagation)', () => {
  const OVERLAP_REQUEST_COUNT = 1000;
  const OVERLAP_SOCKET_COUNT = 100;
  let server;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [RequestChainModule],
    }).compile();

    app = module.createNestApplication();
    server = app.getHttpServer();
    await listenOnLoopback(app);
    baseUrl = await app.getUrl();
  });

  describe('when service from parent module is request scoped', () => {
    beforeAll(async () => {
      const performHttpCall = end =>
        request(server)
          .get('/hello')
          .end(err => {
            if (err) return end(err);
            end();
          });
      await new Promise<any>(resolve => performHttpCall(resolve));
      await new Promise<any>(resolve => performHttpCall(resolve));
      await new Promise<any>(resolve => performHttpCall(resolve));
    });

    it(`should not fail`, () => {
      expect(RequestChainService.COUNTER).toEqual(3);
    });
  });

  describe('when service from parent module is request scoped under overlapping requests', () => {
    let counterBefore: number;
    let responses: request.Response[];
    let agent: Agent;

    beforeAll(async () => {
      agent = new Agent({ keepAlive: true, maxSockets: OVERLAP_SOCKET_COUNT });
      counterBefore = RequestChainService.COUNTER;
      responses = await Promise.all(
        Array.from({ length: OVERLAP_REQUEST_COUNT }, () =>
          request(baseUrl).get('/hello').agent(agent),
        ),
      );
    }, 20000);

    afterAll(() => {
      agent.destroy();
    });

    it('should complete every overlapping request successfully', () => {
      expect(responses.map(response => response.status)).toEqual(
        Array.from({ length: OVERLAP_REQUEST_COUNT }, () => 200),
      );
    });

    it('should create the request-scoped dependency chain for every overlapping request', () => {
      expect(RequestChainService.COUNTER - counterBefore).toBe(
        OVERLAP_REQUEST_COUNT,
      );
    });
  });

  afterAll(async () => {
    await app.close();
  });
});
