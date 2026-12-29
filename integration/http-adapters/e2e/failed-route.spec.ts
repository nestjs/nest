import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { adapters, createApp } from '../src/adapters.js';
import { FailedRouteModule } from '../src/failed-route/failed-route.module.js';

describe.each(adapters('express', 'fastify', 'node'))(
  'Headers of a route that fails (%s)',
  name => {
    let app: INestApplication;
    const get = (path: string) => request(app.getHttpServer()).get(path);

    beforeAll(async () => {
      app = await createApp(name, FailedRouteModule);
    });

    afterAll(async () => {
      await app.close();
    });

    it('should not send an error of the handler as an attachment', async () => {
      const res = await get('/reports/2');

      expect(res.status).toBe(404);
      expect(res.headers).not.toHaveProperty('content-disposition');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.message).toBe('No such report');
    });

    it('should not send an error of a pipe as an attachment', async () => {
      const res = await get('/reports/latest');

      expect(res.status).toBe(400);
      expect(res.headers).not.toHaveProperty('content-disposition');
    });

    it('should not announce an encoding that the error does not have', async () => {
      const res = await get('/compressed');

      expect(res.status).toBe(404);
      expect(res.headers).not.toHaveProperty('content-encoding');
      expect(res.body.message).toBe('No such report');
    });

    it('should drop content headers already set when a header callback throws', async () => {
      const res = await get('/missing-report');

      expect(res.status).toBe(404);
      expect(res.headers).not.toHaveProperty('content-encoding');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.message).toBe('No such report');
    });

    it('should not send the language and range of the body with an error', async () => {
      const res = await get('/partial');

      expect(res.status).toBe(404);
      expect(res.headers).not.toHaveProperty('content-language');
      expect(res.headers).not.toHaveProperty('content-range');
    });

    it('should keep the headers of a route that succeeds', async () => {
      const res = await get('/reports/1');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="report.csv"',
      );
      expect(res.text).toBe('a,b');
    });
  },
);
