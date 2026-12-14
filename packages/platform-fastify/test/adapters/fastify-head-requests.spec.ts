import { StreamableFile } from '@nestjs/common';
import { createReadStream } from 'fs';
import * as net from 'net';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { Readable } from 'stream';
import { FastifyAdapter } from '../../adapters/fastify-adapter.js';

describe('FastifyAdapter HEAD requests', () => {
  let adapter: FastifyAdapter;

  beforeEach(() => {
    adapter = new FastifyAdapter();
  });

  afterEach(async () => {
    await adapter.close();
  });

  describe('for a StreamableFile', () => {
    const chunkCount = 1000;
    const chunk = Buffer.alloc(1024);
    const length = chunkCount * chunk.length;
    let reads: number;
    let source: Readable;

    beforeEach(() => {
      reads = 0;
      source = new Readable({
        read() {
          this.push(++reads > chunkCount ? null : chunk);
        },
      });
    });

    const fileWithHeaders = () =>
      new StreamableFile(source, {
        type: 'text/markdown',
        disposition: 'attachment; filename="file.md"',
        length,
      });

    // A GET route answers HEAD through Fastify's HEAD route, whose onSend
    // handler resumes a stream payload. A HEAD route, like a raw response,
    // pipes the payload into a response that discards it.
    it.each([
      ['a GET route', 'get', false],
      ['a HEAD route', 'head', false],
      ['a raw response', 'get', true],
    ] as const)(
      'should send the headers of the file without reading it (%s)',
      async (_, method, isRaw) => {
        adapter[method]('/file', (_req, reply) =>
          adapter.reply(isRaw ? reply.raw : reply, fileWithHeaders()),
        );

        const response = await adapter.inject({ method: 'HEAD', url: '/file' });
        await vi.waitFor(() => expect(source.destroyed).toBe(true));

        expect(reads).toBe(0);
        expect(response.statusCode).toBe(200);
        expect(response.headers).toMatchObject({
          'content-type': 'text/markdown',
          'content-disposition': 'attachment; filename="file.md"',
          'content-length': `${length}`,
        });
        expect(response.payload).toBe('');
      },
    );

    it.each([
      ['a GET route', 'get', false],
      ['a HEAD route', 'head', false],
      ['a raw response', 'get', true],
    ] as const)(
      'should answer a route that declares trailers (%s)',
      async (_, method, isRaw) => {
        adapter[method]('/file', (_req, reply) => {
          reply.header('Trailer', 'Content-MD5');
          return adapter.reply(isRaw ? reply.raw : reply, fileWithHeaders());
        });

        const response = await adapter.inject({ method: 'HEAD', url: '/file' });

        expect(response.statusCode).toBe(200);
        expect(response.headers.trailer).toBeUndefined();
        expect(response.headers['content-length']).toBe(`${length}`);
      },
    );

    it('should still send the whole file for a GET request', async () => {
      adapter.get('/file', (_req, reply) =>
        adapter.reply(reply, fileWithHeaders()),
      );

      const response = await adapter.inject({ method: 'GET', url: '/file' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-length']).toBe(`${length}`);
      expect(response.rawPayload.length).toBe(length);
    });

    it('should leave no unhandled error when the file cannot be opened', async () => {
      // fs.createReadStream() still emits ENOENT when destroyed before the
      // open fails
      const missing = createReadStream(
        join(import.meta.dirname, 'does-not-exist.txt'),
      );
      adapter.get('/file', (_req, reply) =>
        adapter.reply(reply, new StreamableFile(missing)),
      );

      const response = await adapter.inject({ method: 'HEAD', url: '/file' });
      await vi.waitFor(() => expect(missing.closed).toBe(true));

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('application/octet-stream');
      expect(missing.errored).toMatchObject({ code: 'ENOENT' });
    });
  });

  // Node only sends a "Trailer" header with a chunked body
  describe('on a route that declares trailers', () => {
    const serve = (answer: (reply: any) => unknown) =>
      adapter.get('/', (_req, reply) => {
        reply.header('Trailer', 'Content-MD5');
        return answer(reply);
      });

    it('should send an error body without the header', async () => {
      serve(reply =>
        adapter.reply(reply, { statusCode: 400, message: 'Bad' }, 400),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).toBe(400);
      expect(response.headers.trailer).toBeUndefined();
      expect(response.json()).toEqual({ statusCode: 400, message: 'Bad' });
    });

    it('should send a file of known length without the header', async () => {
      serve(reply =>
        adapter.reply(reply, new StreamableFile(Buffer.from('data'))),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).toBe(200);
      expect(response.headers.trailer).toBeUndefined();
      expect(response.payload).toBe('data');
    });

    it('should answer a file with a 204 without the header', async () => {
      serve(reply =>
        adapter.reply(reply, new StreamableFile(Buffer.from('x')), 204),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).toBe(204);
      expect(response.headers.trailer).toBeUndefined();
    });

    it.each([
      ['a stream', () => Readable.from([Buffer.from('data')])],
      ['a web Response', () => new Response('data')],
    ])('should keep the header of %s', async (_, createBody) => {
      serve(reply => adapter.reply(reply, createBody()));

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).toBe(200);
      expect(response.headers.trailer).toBe('Content-MD5');
      expect(response.payload).toBe('data');
    });

    it('should send a file to an HTTP/1.0 client without the header', async () => {
      serve(reply =>
        adapter.reply(
          reply,
          new StreamableFile(Readable.from([Buffer.from('data')])),
        ),
      );
      await adapter.listen(0, '127.0.0.1');
      const { port } = adapter.getHttpServer().address() as AddressInfo;

      const raw = await new Promise<string>((resolve, reject) => {
        let data = '';
        net
          .connect(port, '127.0.0.1', function () {
            this.write('GET / HTTP/1.0\r\nHost: localhost\r\n\r\n');
          })
          .setEncoding('utf8')
          .on('data', chunk => (data += chunk))
          .on('end', () => resolve(data))
          .on('error', reject);
      });

      expect(raw).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
      expect(raw).not.toMatch(/^Trailer:/im);
      expect(raw.endsWith('\r\n\r\ndata')).toBe(true);
    });

    it('should keep the header of a file without a length', async () => {
      serve(reply =>
        adapter.reply(
          reply,
          new StreamableFile(Readable.from([Buffer.from('data')])),
        ),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).toBe(200);
      expect(response.headers.trailer).toBe('Content-MD5');
      expect(response.payload).toBe('data');
    });
  });
});
