import {
  ExpressAdapter,
  NestExpressApplication,
} from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'fs';
import { get } from 'http';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import {
  getHttpBaseOptions,
  sendCanceledHttpRequest,
  sendHttpRequest,
} from './utils.js';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

const readme = readFileSync(join(process.cwd(), 'Readme.md'));
const readmeString = readme.toString();

describe('Express FileSend', () => {
  let app: NestExpressApplication;

  beforeEach(async () => {
    const modRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modRef.createNestApplication(new ExpressAdapter());
    await listenOnLoopback(app);
  });

  it('should return a file from a stream', async () => {
    return request(app.getHttpServer())
      .get('/file/stream/')
      .expect(200)
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should return a file from a buffer', async () => {
    return request(app.getHttpServer())
      .get('/file/buffer')
      .expect(200)
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should not stream a non-file', async () => {
    return request(app.getHttpServer())
      .get('/non-file/pipe-method')
      .expect(200)
      .expect({ value: 'Hello world' });
  });
  it('should return a raw buffer as binary, not as a JSON dump', async () => {
    return request(app.getHttpServer())
      .get('/raw/buffer')
      .expect(200)
      .expect('Content-Type', 'application/octet-stream')
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should return a raw Uint8Array as binary, not as a JSON dump', async () => {
    return request(app.getHttpServer())
      .get('/raw/uint8array')
      .expect(200)
      .expect('Content-Type', 'application/octet-stream')
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should return a raw ArrayBuffer as binary, not as an empty JSON object', async () => {
    return request(app.getHttpServer())
      .get('/raw/arraybuffer')
      .expect(200)
      .expect('Content-Type', 'application/octet-stream')
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should return a file from an RxJS stream', async () => {
    return request(app.getHttpServer())
      .get('/file/rxjs/stream/')
      .expect(200)
      .expect(res => {
        expect(res.body.toString()).toBe(readmeString);
      });
  });
  it('should return a file with correct headers', async () => {
    return request(app.getHttpServer())
      .get('/file/with/headers')
      .expect(200)
      .expect('Content-Type', 'text/markdown')
      .expect('Content-Disposition', 'attachment; filename="Readme.md"')
      .expect('Content-Length', readme.byteLength.toString())
      .expect(res => {
        expect(res.text).toBe(readmeString);
      });
  });
  it('should return an error if the file does not exist', async () => {
    return request(app.getHttpServer()).get('/file/not/exist').expect(400);
  });
  it('should answer a HEAD request with the headers of a file', async () => {
    return request(app.getHttpServer())
      .head('/file/with/headers')
      .expect(200)
      .expect('Content-Type', 'text/markdown')
      .expect('Content-Disposition', 'attachment; filename="Readme.md"')
      .expect('Content-Length', readme.byteLength.toString());
  });
  it('should answer a HEAD request with an error if the file does not exist', async () => {
    return request(app.getHttpServer()).head('/file/not/exist').expect(400);
  });
  it('should return an error if the file does not exist and its type is malformed', async () => {
    await request(app.getHttpServer())
      .get('/file/not/exist/malformed-type')
      .expect(400, 'Bad Request')
      .expect('Content-Type', 'text/plain; charset=utf-8');
    await request(app.getHttpServer())
      .head('/file/not/exist/malformed-type')
      .expect(400);
  });
  it('should not complete the response when the stream fails after sending data', async () => {
    const url = await getHttpBaseOptions(app);
    const complete = await new Promise<boolean>(resolve => {
      get(new URL('/file/fails/midway', url), res => {
        res.resume();
        res.on('close', () => resolve(res.complete));
      }).on('error', () => resolve(false));
    });
    expect(complete).toBe(false);
  });
  // TODO: temporarily turned off (flaky test)
  it.skip('should allow for the client to end the response and be able to make another', async () => {
    const url = await getHttpBaseOptions(app);
    await sendCanceledHttpRequest(new URL('/file/slow', url));
    const res = await sendHttpRequest(new URL('/file/stream', url));
    expect(res.statusCode).toBe(200);
  });
});
