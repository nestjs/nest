import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { adapters, createApp } from '../src/adapters.js';
import { ResponsesModule } from '../src/responses/responses.module.js';

describe.each(adapters('express', 'node'))(
  'Response headers after the reply (%s)',
  name => {
    let app: INestApplication;
    let read: (res: any) => unknown;
    let seen: Promise<unknown>;

    beforeAll(async () => {
      app = await createApp(name, ResponsesModule, app => {
        app.use((req: any, res: any, next: () => void) => {
          if (req.headers['x-chunked']) {
            res.setHeader('Transfer-Encoding', 'chunked');
          }
          seen = new Promise(resolve =>
            res.on('finish', () => resolve(read(res))),
          );
          // what compression() does, through on-headers
          if (req.headers['x-no-length']) {
            const { writeHead } = res;
            res.writeHead = (status: number, headers = {}) => {
              for (const [name, value] of Object.entries(headers)) {
                res.setHeader(name, value);
              }
              res.removeHeader('Content-Length');
              return writeHead.call(res, status);
            };
          }
          next();
        });
      });
    });

    afterAll(async () => {
      await app.close();
    });

    it.each([
      ['a JSON reply', '/redirect-dynamic-missing', 404],
      ['a binary reply', '/buffer', 200],
    ])(
      'should let a "finish" listener read the headers of %s',
      async (_, path, status) => {
        read = res => ({
          type: res.getHeader('content-type'),
          length: Number(res.get('Content-Length')),
          hasLength: res.hasHeader('content-length'),
          all: res.getHeaders()['content-type'],
          names: res.getHeaderNames().includes('content-length'),
        });
        const res = await request(app.getHttpServer()).get(path);

        expect(res.status).toBe(status);
        expect(await seen).toEqual({
          type: res.headers['content-type'],
          length: Number(res.headers['content-length']),
          hasLength: true,
          all: res.headers['content-type'],
          names: true,
        });
      },
    );

    it('should not report a length the reply was sent without', async () => {
      read = res => res.hasHeader('content-length');
      const res = await request(app.getHttpServer())
        .get('/redirect-dynamic-missing')
        .set('x-chunked', '1');

      expect(res.headers['content-length']).toBeUndefined();
      expect(await seen).toBe(false);
    });

    it('should not report the length a middleware took off the reply', async () => {
      read = res => [
        res.getHeader('content-type'),
        res.hasHeader('content-length'),
      ];
      const res = await request(app.getHttpServer())
        .get('/redirect-dynamic-missing')
        .set('x-no-length', '1');

      expect(res.headers['content-length']).toBeUndefined();
      expect(await seen).toEqual([res.headers['content-type'], false]);
    });
  },
);
