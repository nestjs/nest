import { StreamableFile } from '@nestjs/common';
import { expect } from 'chai';
import { createReadStream } from 'fs';
import * as net from 'net';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { Readable } from 'stream';
import { FastifyAdapter } from '../../adapters/fastify-adapter';

describe('FastifyAdapter HEAD requests', () => {
  let adapter: FastifyAdapter;

  beforeEach(() => {
    adapter = new FastifyAdapter();
  });

  afterEach(async () => {
    await adapter.close();
  });

  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };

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
    (
      [
        ['a GET route', 'get', false],
        ['a HEAD route', 'head', false],
        ['a raw response', 'get', true],
      ] as const
    ).forEach(([name, method, isRaw]) => {
      it(`should send the headers of the file without reading it (${name})`, async () => {
        adapter[method]('/file', (_req, reply) =>
          adapter.reply(isRaw ? reply.raw : reply, fileWithHeaders()),
        );

        const response = await adapter.inject({ method: 'HEAD', url: '/file' });
        await waitFor(() => source.destroyed);

        expect(source.destroyed).to.be.true;
        expect(reads).to.equal(0);
        expect(response.statusCode).to.equal(200);
        expect(response.headers).to.include({
          'content-type': 'text/markdown',
          'content-disposition': 'attachment; filename="file.md"',
          'content-length': `${length}`,
        });
        expect(response.payload).to.equal('');
      });
    });

    it('should still send the whole file for a GET request', async () => {
      adapter.get('/file', (_req, reply) =>
        adapter.reply(reply, fileWithHeaders()),
      );

      const response = await adapter.inject({ method: 'GET', url: '/file' });

      expect(response.statusCode).to.equal(200);
      expect(response.headers['content-length']).to.equal(`${length}`);
      expect(response.rawPayload.length).to.equal(length);
    });

    it('should leave no unhandled error when the file cannot be opened', async () => {
      // fs.createReadStream() still emits ENOENT when destroyed before the
      // open fails
      const missing = createReadStream(join(__dirname, 'does-not-exist.txt'));
      adapter.get('/file', (_req, reply) =>
        adapter.reply(reply, new StreamableFile(missing)),
      );

      const response = await adapter.inject({ method: 'HEAD', url: '/file' });
      await waitFor(() => missing.closed);

      expect(missing.closed).to.be.true;
      expect(response.statusCode).to.equal(200);
      expect(response.headers['content-type']).to.equal(
        'application/octet-stream',
      );
      expect(missing.errored).to.include({ code: 'ENOENT' });
    });

    for (const [name, method, isRaw] of [
      ['a GET route', 'get', false],
      ['a HEAD route', 'head', false],
      ['a raw response', 'get', true],
    ] as const) {
      it(`should answer a route that declares trailers (${name})`, async () => {
        adapter[method]('/file', (_req, reply) => {
          reply.header('Trailer', 'Content-MD5');
          return adapter.reply(isRaw ? reply.raw : reply, fileWithHeaders());
        });

        const response = await adapter.inject({ method: 'HEAD', url: '/file' });

        expect(response.statusCode).to.equal(200);
        expect(response.headers.trailer).to.be.undefined;
        expect(response.headers['content-length']).to.equal(`${length}`);
      });
    }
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

      expect(response.statusCode).to.equal(400);
      expect(response.headers.trailer).to.be.undefined;
      expect(response.json()).to.deep.equal({
        statusCode: 400,
        message: 'Bad',
      });
    });

    it('should send a file of known length without the header', async () => {
      serve(reply =>
        adapter.reply(reply, new StreamableFile(Buffer.from('data'))),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).to.equal(200);
      expect(response.headers.trailer).to.be.undefined;
      expect(response.payload).to.equal('data');
    });

    it('should answer a file with a 204 without the header', async () => {
      serve(reply =>
        adapter.reply(reply, new StreamableFile(Buffer.from('x')), 204),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).to.equal(204);
      expect(response.headers.trailer).to.be.undefined;
    });

    it('should keep the header of a file without a length', async () => {
      serve(reply =>
        adapter.reply(
          reply,
          new StreamableFile(Readable.from([Buffer.from('data')])),
        ),
      );

      const response = await adapter.inject({ method: 'GET', url: '/' });

      expect(response.statusCode).to.equal(200);
      expect(response.headers.trailer).to.equal('Content-MD5');
      expect(response.payload).to.equal('data');
    });

    for (const [name, createBody] of [
      ['a stream', () => Readable.from([Buffer.from('data')])],
      ['a web Response', () => new Response('data')],
    ] as const) {
      it(`should keep the header of ${name}`, async () => {
        serve(reply => adapter.reply(reply, createBody()));

        const response = await adapter.inject({ method: 'GET', url: '/' });

        expect(response.statusCode).to.equal(200);
        expect(response.headers.trailer).to.equal('Content-MD5');
        expect(response.payload).to.equal('data');
      });
    }

    it('should send a file to an HTTP/1.0 client without the header', async () => {
      serve(reply =>
        adapter.reply(
          reply,
          new StreamableFile(Readable.from([Buffer.from('data')])),
        ),
      );
      await new Promise<void>(resolve =>
        adapter.listen(0, '127.0.0.1', () => resolve()),
      );
      const { port } = adapter.getHttpServer().address() as AddressInfo;

      const raw = await new Promise<string>((resolve, reject) => {
        let data = '';
        net
          .connect(port, '127.0.0.1', function () {
            this.write('GET / HTTP/1.0\r\nHost: localhost\r\n\r\n');
          })
          .setEncoding('utf8')
          .on('data', (chunk: string) => (data += chunk))
          .on('end', () => resolve(data))
          .on('error', reject);
      });

      expect(raw).to.match(/^HTTP\/1\.1 200 OK\r\n/);
      expect(raw).to.not.match(/^Trailer:/im);
      expect(raw.endsWith('\r\n\r\ndata')).to.be.true;
    });
  });
});
