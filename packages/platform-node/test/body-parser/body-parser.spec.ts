import { AsyncLocalStorage } from 'async_hooks';
import { once } from 'events';
import http, { IncomingMessage, ServerResponse } from 'http';
import { connect, type AddressInfo } from 'net';
import { brotliCompressSync, deflateSync, Gunzip, gzipSync } from 'zlib';
import { UnauthorizedException } from '@nestjs/common';
import {
  BodyChunks,
  DecoderSlots,
  json,
  raw,
  text,
  urlencoded,
} from '../../body-parser/body-parser.js';

type Middleware = ReturnType<typeof json>;

interface ParsedRequest extends IncomingMessage {
  body?: any;
  rawBody?: Buffer;
}

interface TestRequest {
  method?: string;
  headers?: Record<string, string>;
  /**
   * Sent with a Content-Length, or with chunked transfer encoding when given
   * as several chunks.
   */
  body?: string | Buffer | Array<string | Buffer>;
}

interface Outcome {
  status: number;
  req: ParsedRequest;
  /** The error the parsers passed to `next()`, if any. */
  error?: any;
}

const JSON_TYPE = { 'content-type': 'application/json' };
const FORM_TYPE = { 'content-type': 'application/x-www-form-urlencoded' };
const TEXT_TYPE = { 'content-type': 'text/plain' };
const BINARY_TYPE = { 'content-type': 'application/octet-stream' };

const servers: http.Server[] = [];

async function listen(server: http.Server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/**
 * Starts a server running `parsers` in order, like the adapter's middleware
 * chain, and returns a function sending one request to it.
 */
async function startServer(...parsers: Middleware[]) {
  const outcomes: Omit<Outcome, 'status'>[] = [];
  const server = http.createServer((req, res) => {
    const outcome: Omit<Outcome, 'status'> = { req };
    outcomes.push(outcome);
    const runParser = (index: number) => {
      if (index === parsers.length) {
        res.end();
        return;
      }
      parsers[index](req, res, (error?: any) => {
        if (error) {
          outcome.error = error;
          res.statusCode = error.status ?? 500;
          res.end();
          return;
        }
        runParser(index + 1);
      });
    };
    runParser(0);
  });
  const port = await listen(server);

  return ({ method = 'POST', headers = {}, body }: TestRequest = {}) =>
    new Promise<Outcome>((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port, method, path: '/', headers },
        response => {
          response.resume();
          response.on('end', () =>
            resolve({ ...outcomes.at(-1)!, status: response.statusCode! }),
          );
        },
      );
      request.on('error', reject);
      if (Array.isArray(body)) {
        body.forEach(chunk => request.write(chunk));
        request.end();
      } else {
        request.end(body);
      }
    });
}

async function send(parser: Middleware, request: TestRequest) {
  return (await startServer(parser))(request);
}

function expectHttpError(error: any, status: number, type: string) {
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    status,
    statusCode: status,
    expose: true,
    type,
  });
}

describe('body parsers', () => {
  afterEach(async () => {
    delete (Object.prototype as any).polluted;
    await Promise.all(
      servers.splice(0).map(server => {
        server.closeAllConnections();
        return new Promise(resolve => server.close(resolve));
      }),
    );
  });

  describe('json', () => {
    it('should parse an application/json body into req.body', async () => {
      const { status, req } = await send(json(), {
        headers: JSON_TYPE,
        body: '{"name":"nest","tags":["a","b"]}',
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ name: 'nest', tags: ['a', 'b'] });
    });

    it('should give an empty object for an empty body', async () => {
      const { status, req } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-length': '0' },
        body: '',
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({});
    });

    it('should skip a request without a body and leave req.body undefined', async () => {
      const { status, req, error } = await send(json(), {
        method: 'GET',
        headers: JSON_TYPE,
      });

      expect(req.headers).not.toHaveProperty('content-length');
      expect(req.headers).not.toHaveProperty('transfer-encoding');
      expect(status).toBe(200);
      expect(error).toBeUndefined();
      expect(req.body).toBeUndefined();
    });

    it('should leave a body of another media type unread for the next parser', async () => {
      const request = await startServer(json(), text());

      const { req } = await request({ headers: TEXT_TYPE, body: 'hello' });

      expect(req.body).toBe('hello');
    });

    describe('strict', () => {
      it.each(['"nest"', '42'])(
        'should reject the top-level primitive %s with 400 by default',
        async body => {
          const { status, error, req } = await send(json(), {
            headers: JSON_TYPE,
            body,
          });

          expect(status).toBe(400);
          expect(error).toBeInstanceOf(SyntaxError);
          expectHttpError(error, 400, 'entity.parse.failed');
          expect(error.body).toBe(body);
          expect(req.body).toBeUndefined();
        },
      );

      it.each([
        ['"nest"', 'nest'],
        ['42', 42],
      ])(
        'should accept the top-level primitive %s with strict: false',
        async (body, expected) => {
          const { status, req } = await send(json({ strict: false }), {
            headers: JSON_TYPE,
            body,
          });

          expect(status).toBe(200);
          expect(req.body).toBe(expected);
        },
      );
    });

    it('should reject invalid JSON with a 400 SyntaxError', async () => {
      const { status, error } = await send(json(), {
        headers: JSON_TYPE,
        body: '{"name":',
      });

      expect(status).toBe(400);
      expect(error).toBeInstanceOf(SyntaxError);
      expectHttpError(error, 400, 'entity.parse.failed');
      expect(error.body).toBe('{"name":');
    });

    it.each([true, false])(
      'should reject a body of only whitespace with 400 (strict: %s)',
      async strict => {
        const { status, error } = await send(json({ strict }), {
          headers: JSON_TYPE,
          body: ' \r\n',
        });

        expect(status).toBe(400);
        expectHttpError(error, 400, 'entity.parse.failed');
      },
    );

    it('should ignore a UTF-8 byte order mark', async () => {
      const { status, req } = await send(json(), {
        headers: JSON_TYPE,
        body: '\uFEFF{"name":"nest"}',
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ name: 'nest' });
    });

    it('should pass the reviver to JSON.parse', async () => {
      const reviver = (key: string, value: any) =>
        key === 'date' ? new Date(value) : value;

      const { req } = await send(json({ reviver }), {
        headers: JSON_TYPE,
        body: '{"date":"2020-01-02T03:04:05.000Z","count":1}',
      });

      expect(req.body).toEqual({
        date: new Date('2020-01-02T03:04:05.000Z'),
        count: 1,
      });
    });

    describe('type', () => {
      it.each([
        {
          name: 'a media type',
          type: 'application/csp-report',
          contentType: 'application/csp-report',
          parsed: true,
        },
        {
          name: 'a media type replacing the default',
          type: 'application/csp-report',
          contentType: 'application/json',
          parsed: false,
        },
        {
          name: 'an array of media types',
          type: ['application/json', 'application/csp-report'],
          contentType: 'application/csp-report',
          parsed: true,
        },
        {
          name: 'a wildcard pattern',
          type: 'application/*+json',
          contentType: 'application/vnd.api+json',
          parsed: true,
        },
        {
          name: 'an extension name',
          type: 'json',
          contentType: 'application/json; charset=utf-8',
          parsed: true,
        },
      ])(
        'should accept $name ($contentType parsed: $parsed)',
        async ({ type, contentType, parsed }) => {
          const { req } = await send(json({ type }), {
            headers: { 'content-type': contentType },
            body: '{"name":"nest"}',
          });

          expect(req.body).toEqual(parsed ? { name: 'nest' } : undefined);
        },
      );

      it('should let a function decide which requests to parse', async () => {
        const type = vi.fn(
          (req: IncomingMessage) => req.headers['x-parse'] === 'json',
        );
        const request = await startServer(json({ type }));

        const accepted = await request({
          headers: { ...TEXT_TYPE, 'x-parse': 'json' },
          body: '{"name":"nest"}',
        });
        const skipped = await request({
          headers: JSON_TYPE,
          body: '{"name":"nest"}',
        });

        expect(type).toHaveBeenCalledWith(accepted.req);
        expect(accepted.req.body).toEqual({ name: 'nest' });
        expect(skipped.req.body).toBeUndefined();
      });
    });
  });

  describe('limit', () => {
    it('should default to 100kb', async () => {
      const request = await startServer(text());

      const atLimit = await request({
        headers: TEXT_TYPE,
        body: 'a'.repeat(100 * 1024),
      });
      const overLimit = await request({
        headers: TEXT_TYPE,
        body: 'a'.repeat(100 * 1024 + 1),
      });

      expect(atLimit.status).toBe(200);
      expect(atLimit.req.body).toHaveLength(100 * 1024);
      expect(overLimit.status).toBe(413);
    });

    it('should accept a number of bytes and reject a larger declared Content-Length with 413', async () => {
      const request = await startServer(raw({ limit: 10 }));

      const atLimit = await request({
        headers: BINARY_TYPE,
        body: '0123456789',
      });
      const overLimit = await request({
        headers: BINARY_TYPE,
        body: '0123456789!',
      });

      expect(atLimit.status).toBe(200);
      expect(overLimit.status).toBe(413);
      expectHttpError(overLimit.error, 413, 'entity.too.large');
      expect(overLimit.error).toMatchObject({
        expected: 11,
        length: 11,
        limit: 10,
      });
    });

    it('should accept a string with a unit', async () => {
      const request = await startServer(text({ limit: '1kb' }));

      const atLimit = await request({
        headers: TEXT_TYPE,
        body: 'a'.repeat(1024),
      });
      const overLimit = await request({
        headers: TEXT_TYPE,
        body: 'a'.repeat(1025),
      });

      expect(atLimit.status).toBe(200);
      expect(overLimit.status).toBe(413);
      expectHttpError(overLimit.error, 413, 'entity.too.large');
    });

    it('should reject a body streamed past the limit without a Content-Length with 413', async () => {
      const { status, error, req } = await send(raw({ limit: 10 }), {
        headers: BINARY_TYPE,
        body: ['012345', '678901'],
      });

      expect(req.headers['transfer-encoding']).toBe('chunked');
      expect(status).toBe(413);
      expectHttpError(error, 413, 'entity.too.large');
      expect(error).toMatchObject({ limit: 10, received: 12 });
    });

    it('should reject a compressed body that inflates past the limit with 413', async () => {
      const compressed = gzipSync(`[${'0,'.repeat(100 * 1024)}0]`);
      expect(compressed.length).toBeLessThan(1024);

      const { status, error } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
        body: compressed,
      });

      expect(status).toBe(413);
      expectHttpError(error, 413, 'entity.too.large');
      expect(error.limit).toBe(100 * 1024);
      expect(error.received).toBeGreaterThan(100 * 1024);
    });

    it.each([-1, NaN, 'abc', '10 parsecs'])(
      'should throw when the parser is created with the limit %s',
      limit => {
        expect(() => json({ limit })).toThrow(TypeError);
      },
    );

    it('should take Infinity for no limit, as body-parser does', async () => {
      const { status, req } = await send(json({ limit: Infinity }), {
        headers: JSON_TYPE,
        body: JSON.stringify({ data: 'x'.repeat(200 * 1024) }),
      });

      expect(status).toBe(200);
      expect(req.body.data).toHaveLength(200 * 1024);
    });

    it.each(['1tb', '2PB', '1.5 gb'])(
      'should take the limit %s, as the "bytes" package does',
      limit => {
        expect(() => json({ limit })).not.toThrow();
      },
    );

    it('should validate the limit of every parser', () => {
      for (const parser of [json, urlencoded, text, raw]) {
        expect(() => parser({ limit: -1 })).toThrow(TypeError);
      }
    });

    it('should use the default for a null limit, as body-parser does', async () => {
      const { status } = await send(json({ limit: null as any }), {
        headers: JSON_TYPE,
        body: JSON.stringify({ data: 'x'.repeat(100 * 1024) }),
      });

      expect(status).toBe(413);
    });
  });

  describe('inflate', () => {
    it.each([
      ['gzip', gzipSync],
      ['deflate', deflateSync],
      ['br', brotliCompressSync],
    ])('should decompress a %s body', async (encoding, compress) => {
      const { status, req } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-encoding': encoding },
        body: compress('{"name":"nest"}'),
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ name: 'nest' });
    });

    it('should read a body with an empty content-encoding as is, as body-parser does', async () => {
      // An empty header is an empty list of codings
      const { status, req } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-encoding': '' },
        body: '{"name":"nest"}',
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ name: 'nest' });
    });

    it('should reject an encoded body with 415 when inflate is false', async () => {
      const { status, error } = await send(json({ inflate: false }), {
        headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
        body: gzipSync('{"name":"nest"}'),
      });

      expect(status).toBe(415);
      expectHttpError(error, 415, 'encoding.unsupported');
      expect(error.encoding).toBe('gzip');
    });

    it('should reject an unsupported content encoding with 415', async () => {
      const { status, error } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-encoding': 'compress' },
        body: 'compressed',
      });

      expect(status).toBe(415);
      expectHttpError(error, 415, 'encoding.unsupported');
      expect(error.encoding).toBe('compress');
    });

    it.each([
      ['not gzip at all', Buffer.from('not gzip at all')],
      ['truncated', gzipSync('{"name":"nest"}').subarray(0, 12)],
    ])(
      'should reject a corrupt (%s) gzip body with 400 and keep serving',
      async (_, body) => {
        const request = await startServer(json());

        const corrupt = await request({
          headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
          body,
        });
        const valid = await request({
          headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
          body: gzipSync('{"name":"nest"}'),
        });

        expect(corrupt.status).toBe(400);
        expectHttpError(corrupt.error, 400, 'stream.error');
        expect(valid.status).toBe(200);
        expect(valid.req.body).toEqual({ name: 'nest' });
      },
    );
  });

  describe('charset', () => {
    it('should decode utf-8 by default', async () => {
      const { req } = await send(json(), {
        headers: JSON_TYPE,
        body: Buffer.from('{"name":"nést 🚀"}', 'utf8'),
      });

      expect(req.body).toEqual({ name: 'nést 🚀' });
    });

    it.each([
      ['json', json, 'application/json; charset=""', { name: 'nést' }],
      [
        'urlencoded',
        urlencoded,
        'application/x-www-form-urlencoded; charset=""',
        { name: 'nést' },
      ],
      ['text', text, 'text/plain; charset=""', 'name=nést'],
    ])(
      'should use the default charset for an empty charset parameter, as body-parser does (%s)',
      async (_, parser, contentType, expected) => {
        const body = parser === json ? '{"name":"nést"}' : 'name=nést';
        const { status, req } = await send(parser(), {
          headers: { 'content-type': contentType },
          body: Buffer.from(body, 'utf8'),
        });

        expect(status).toBe(200);
        expect(req.body).toEqual(expected);
      },
    );

    it.each([
      ['json', json, 'application/json; charset=iso-8859-1', 'iso-8859-1'],
      [
        'urlencoded',
        urlencoded,
        'application/x-www-form-urlencoded; charset=utf-16',
        'utf-16',
      ],
      ['text', text, 'text/plain; charset=x-unknown', 'x-unknown'],
    ])(
      'should reject an unsupported charset with 415 (%s)',
      async (_, parser, contentType, charset) => {
        const { status, error } = await send(parser(), {
          headers: { 'content-type': contentType },
          body: 'a=1',
        });

        expect(status).toBe(415);
        expectHttpError(error, 415, 'charset.unsupported');
        expect(error.charset).toBe(charset);
      },
    );

    it('should read a quoted charset parameter', async () => {
      const { req } = await send(text(), {
        headers: { 'content-type': 'text/plain; charset="ISO-8859-1"' },
        body: Buffer.from('café', 'latin1'),
      });

      expect(req.body).toBe('café');
    });

    it('should read the charset of a Content-Type with a trailing ";", as body-parser does', async () => {
      const { req } = await send(urlencoded(), {
        headers: {
          'content-type':
            'application/x-www-form-urlencoded; charset=iso-8859-1;',
        },
        body: Buffer.from('a=café', 'latin1'),
      });

      expect(req.body).toEqual({ a: 'café' });
    });

    it.each([
      ['a big-endian byte order mark', [0xfe, 0xff, 0, 0x68, 0, 0x69]],
      ['a little-endian byte order mark', [0xff, 0xfe, 0x68, 0, 0x69, 0]],
      ['big-endian ASCII without a byte order mark', [0, 0x68, 0, 0x69]],
      ['little-endian ASCII without a byte order mark', [0x68, 0, 0x69, 0]],
    ])(
      'should decode "utf-16" with %s, as iconv-lite does',
      async (_, bytes) => {
        const { req } = await send(text(), {
          headers: { 'content-type': 'text/plain; charset=utf-16' },
          body: Buffer.from(bytes),
        });

        expect(req.body).toBe('hi');
      },
    );

    it('should not take a "charset=" inside another quoted parameter for the charset', async () => {
      const { req } = await send(text(), {
        headers: { 'content-type': 'text/plain; foo="bar; charset=utf-16le"' },
        body: Buffer.from('héllo', 'utf8'),
      });

      expect(req.body).toBe('héllo');
    });

    it('should read the charset of every request when the Content-Type changes between requests', async () => {
      const request = await startServer(text());
      const bodies: unknown[] = [];

      for (const contentType of [
        'text/plain; charset=iso-8859-1',
        'text/plain; charset=utf-8',
        'text/plain',
        'text/plain; charset=iso-8859-1',
      ]) {
        const encoding = contentType.endsWith('iso-8859-1') ? 'latin1' : 'utf8';
        const { req } = await request({
          headers: { 'content-type': contentType },
          body: Buffer.from('café', encoding),
        });
        bodies.push(req.body);
      }

      expect(bodies).toEqual(['café', 'café', 'café', 'café']);
    });
  });

  describe('verify', () => {
    it('should receive the exact raw bytes and the charset', async () => {
      const verify = vi.fn();
      const chunks = ['{ "name" :', ' "nést" }\n'];

      const { req } = await send(json({ verify }), {
        headers: JSON_TYPE,
        body: chunks,
      });

      expect(verify).toHaveBeenCalledExactlyOnceWith(
        req,
        expect.any(ServerResponse),
        Buffer.from(chunks.join(''), 'utf8'),
        'utf-8',
      );
      expect(req.body).toEqual({ name: 'nést' });
    });

    it('should reject the request with 403 when it throws', async () => {
      const verify = () => {
        throw new Error('invalid signature');
      };

      const { status, error, req } = await send(json({ verify }), {
        headers: JSON_TYPE,
        body: '{"name":"nest"}',
      });

      expect(status).toBe(403);
      expectHttpError(error, 403, 'entity.verify.failed');
      expect(error.message).toBe('invalid signature');
      expect(req.body).toBeUndefined();
    });

    it('should keep the status of an error that carries one', async () => {
      const verify = () => {
        throw Object.assign(new Error('signature expired'), { status: 401 });
      };

      const { status, error } = await send(json({ verify }), {
        headers: JSON_TYPE,
        body: '{}',
      });

      expect(status).toBe(401);
      expectHttpError(error, 401, 'entity.verify.failed');
    });

    it('should not change the status of a thrown HttpException', async () => {
      const exception = new UnauthorizedException('invalid signature');
      const verify = () => {
        throw exception;
      };

      const { status, error } = await send(json({ verify }), {
        headers: JSON_TYPE,
        body: '{}',
      });

      expect(status).toBe(401);
      expect(error).toBe(exception);
      expect(exception.getStatus()).toBe(401);
    });

    it.each([
      ['an identity', {}, (body: string) => body],
      ['a gzip', { 'content-encoding': 'gzip' }, gzipSync],
    ])(
      'should let the rawBody verifier keep the bytes of %s body',
      async (_, headers, encode) => {
        // The adapter's "rawBody" option stores the buffer on the request
        const verify = (req: ParsedRequest, _res: unknown, buffer: Buffer) => {
          req.rawBody = buffer;
        };
        const body = '{ "name": "nést",\n  "list": [1, 2] }';

        const { req } = await send(json({ verify }), {
          headers: { ...JSON_TYPE, ...headers },
          body: encode(body),
        });

        expect(req.rawBody).toEqual(Buffer.from(body, 'utf8'));
        expect(req.body).toEqual({ name: 'nést', list: [1, 2] });
      },
    );
  });

  describe('prototype poisoning', () => {
    describe('json', () => {
      it.each([
        ['a "__proto__" key', '{"name":"nest","__proto__":{"polluted":true}}'],
        [
          'a unicode-escaped "__proto__" key',
          '{"\\u005f_proto__":{"polluted":true}}',
        ],
        [
          'a nested "constructor.prototype" path',
          '{"a":{"constructor":{"prototype":{"polluted":true}}}}',
        ],
      ])('should reject %s with 400 by default', async (_, body) => {
        const { status, error, req } = await send(json(), {
          headers: JSON_TYPE,
          body,
        });

        expect(status).toBe(400);
        expect(error).toBeInstanceOf(SyntaxError);
        expectHttpError(error, 400, 'entity.parse.failed');
        expect(req.body).toBeUndefined();
        expect(({} as any).polluted).toBeUndefined();
      });

      it('should accept a "constructor" key without a "prototype"', async () => {
        const { status, req } = await send(json(), {
          headers: JSON_TYPE,
          body: '{"constructor":{"name":"nest"}}',
        });

        expect(status).toBe(200);
        expect(req.body.constructor).toEqual({ name: 'nest' });
      });

      it('should drop the offending keys with "remove"', async () => {
        const parser = json({
          onProtoPoisoning: 'remove',
          onConstructorPoisoning: 'remove',
        });

        const { status, req } = await send(parser, {
          headers: JSON_TYPE,
          body: '{"name":"nest","__proto__":{"polluted":true},"a":{"constructor":{"prototype":{"polluted":true}}}}',
        });

        expect(status).toBe(200);
        expect(req.body).toEqual({ name: 'nest', a: {} });
        expect(Object.hasOwn(req.body, '__proto__')).toBe(false);
        expect(Object.hasOwn(req.body.a, 'constructor')).toBe(false);
        expect(({} as any).polluted).toBeUndefined();
      });

      it('should keep the plain JSON.parse() result with "ignore"', async () => {
        const parser = json({
          onProtoPoisoning: 'ignore',
          onConstructorPoisoning: 'ignore',
        });

        const { status, req } = await send(parser, {
          headers: JSON_TYPE,
          body: '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
        });

        expect(status).toBe(200);
        expect(Object.hasOwn(req.body, '__proto__')).toBe(true);
        expect(Object.getPrototypeOf(req.body)).toBe(Object.prototype);
        expect(req.body.constructor).toEqual({
          prototype: { polluted: true },
        });
        expect(({} as any).polluted).toBeUndefined();
      });
    });

    describe('urlencoded (extended)', () => {
      it.each([
        'constructor[prototype][polluted]=yes',
        'a[b][constructor][prototype][polluted]=yes',
      ])('should reject "%s" with 400 by default', async body => {
        const { status, error, req } = await send(
          urlencoded({ extended: true }),
          { headers: FORM_TYPE, body },
        );

        expect(status).toBe(400);
        expectHttpError(error, 400, 'entity.parse.failed');
        expect(req.body).toBeUndefined();
        expect(({} as any).polluted).toBeUndefined();
      });

      it('should drop a "constructor[prototype]" key with "remove"', async () => {
        const parser = urlencoded({
          extended: true,
          onConstructorPoisoning: 'remove',
        });

        const { status, req } = await send(parser, {
          headers: FORM_TYPE,
          body: 'name=nest&constructor[prototype][polluted]=yes',
        });

        expect(status).toBe(200);
        expect(req.body).toEqual({ name: 'nest' });
        expect(Object.hasOwn(req.body, 'constructor')).toBe(false);
      });

      it('should keep a "constructor[prototype]" key as plain data with "ignore"', async () => {
        const parser = urlencoded({
          extended: true,
          onProtoPoisoning: 'ignore',
          onConstructorPoisoning: 'ignore',
        });

        const { status, req } = await send(parser, {
          headers: FORM_TYPE,
          body: 'constructor[prototype][polluted]=yes',
        });

        expect(status).toBe(200);
        expect(req.body.constructor).toEqual({
          prototype: { polluted: 'yes' },
        });
        expect(Object.getPrototypeOf(req.body)).toBe(Object.prototype);
        expect(({} as any).polluted).toBeUndefined();
      });

      it.each([
        '__proto__[polluted]=yes',
        'a[__proto__][polluted]=yes',
        '%5F%5Fproto%5F%5F[polluted]=yes',
      ])('should reject "%s" with 400 by default', async body => {
        const { status, error, req } = await send(
          urlencoded({ extended: true }),
          { headers: FORM_TYPE, body },
        );

        expect(status).toBe(400);
        expectHttpError(error, 400, 'entity.parse.failed');
        expect(req.body).toBeUndefined();
      });

      it.each(['remove', 'ignore'] as const)(
        'should drop a "__proto__" key with "%s", as qs does',
        async onProtoPoisoning => {
          const { status, req } = await send(
            urlencoded({ extended: true, onProtoPoisoning }),
            { headers: FORM_TYPE, body: 'name=nest&__proto__[polluted]=yes' },
          );

          expect(status).toBe(200);
          expect(req.body).toEqual({ name: 'nest' });
        },
      );

      it('should reject a "__proto__" key with 400 by default without extended', async () => {
        const { status, error } = await send(urlencoded(), {
          headers: FORM_TYPE,
          body: 'name=nest&__proto__=yes',
        });

        expect(status).toBe(400);
        expectHttpError(error, 400, 'entity.parse.failed');
      });

      it.each(['error', 'remove', 'ignore'] as const)(
        'should never let a "__proto__" key pollute Object.prototype (%s)',
        async action => {
          const parser = urlencoded({
            extended: true,
            onProtoPoisoning: action,
            onConstructorPoisoning: action,
          });

          await send(parser, {
            headers: FORM_TYPE,
            body: '__proto__[polluted]=yes&a[__proto__][polluted]=yes',
          });

          expect(({} as any).polluted).toBeUndefined();
          expect(Object.prototype).not.toHaveProperty('polluted');
        },
      );
    });
  });

  describe('urlencoded', () => {
    const FORM =
      'plain=value&plus=a+b&escaped=caf%C3%A9&mixed=x+%26+y&a[b]=c&a[d][]=e&list=1&list=2';

    it.each([
      [
        'without extended',
        false,
        {
          plain: 'value',
          plus: 'a b',
          escaped: 'café',
          mixed: 'x & y',
          'a[b]': 'c',
          'a[d][]': 'e',
          list: ['1', '2'],
        },
      ],
      [
        'with extended',
        true,
        {
          plain: 'value',
          plus: 'a b',
          escaped: 'café',
          mixed: 'x & y',
          a: { b: 'c', d: ['e'] },
          list: ['1', '2'],
        },
      ],
    ])(
      'should decode the keys and values that need it, and only those (%s)',
      async (_, extended, expected) => {
        for (const onProtoPoisoning of ['error', 'ignore'] as const) {
          const { req } = await send(
            urlencoded({ extended, onProtoPoisoning }),
            { headers: FORM_TYPE, body: FORM },
          );

          expect(req.body).toEqual(expected);
        }
      },
    );

    it('should decode a latin1 body without escapes as is', async () => {
      const { req } = await send(urlencoded({ defaultCharset: 'iso-8859-1' }), {
        headers: FORM_TYPE,
        body: Buffer.from('a=café+crème&b=caf%E9', 'latin1'),
      });

      expect(req.body).toEqual({ a: 'café crème', b: 'café' });
    });

    it('should decode bodies without a charset with defaultCharset', async () => {
      const { req } = await send(urlencoded({ defaultCharset: 'iso-8859-1' }), {
        headers: FORM_TYPE,
        body: Buffer.from('a=café&b=caf%E9', 'latin1'),
      });

      expect(req.body).toEqual({ a: 'café', b: 'café' });
    });

    it('should throw for a defaultCharset other than utf-8 or iso-8859-1', () => {
      expect(() => urlencoded({ defaultCharset: 'utf-16' as any })).toThrow(
        'option defaultCharset must be either utf-8 or iso-8859-1',
      );
    });

    it('should pick the charset from a "utf8" sentinel with charsetSentinel', async () => {
      const { req } = await send(
        urlencoded({ defaultCharset: 'iso-8859-1', charsetSentinel: true }),
        { headers: FORM_TYPE, body: 'utf8=%E2%9C%93&a=caf%C3%A9' },
      );

      expect(req.body).toEqual({ a: 'café' });
    });

    it('should decode numeric entities with interpretNumericEntities', async () => {
      const { req } = await send(
        urlencoded({
          defaultCharset: 'iso-8859-1',
          interpretNumericEntities: true,
        }),
        { headers: FORM_TYPE, body: 'a=%26%239786%3B' },
      );

      expect(req.body).toEqual({ a: '☺' });
    });

    it.each([0, -1, NaN])(
      'should throw for a parameterLimit of %s, as body-parser does',
      parameterLimit => {
        expect(() => urlencoded({ parameterLimit })).toThrow(TypeError);
      },
    );

    it.each([-1, NaN])(
      'should throw for a depth of %s, as body-parser does',
      depth => {
        expect(() => urlencoded({ extended: true, depth })).toThrow(TypeError);
      },
    );

    it('should parse flat keys by default', async () => {
      const { req } = await send(urlencoded(), {
        headers: FORM_TYPE,
        body: 'name=nest&a[b]=c',
      });

      expect(req.body).toEqual({ name: 'nest', 'a[b]': 'c' });
    });

    it('should parse nested objects and arrays with extended: true', async () => {
      const { req } = await send(urlencoded({ extended: true }), {
        headers: FORM_TYPE,
        body: 'name=nest&a[b]=c&list[]=1&list[]=2',
      });

      expect(req.body).toEqual({
        name: 'nest',
        a: { b: 'c' },
        list: ['1', '2'],
      });
    });

    it('should decode an iso-8859-1 body', async () => {
      const { req } = await send(urlencoded(), {
        headers: {
          'content-type':
            'application/x-www-form-urlencoded; charset=iso-8859-1',
        },
        body: 'name=caf%E9',
      });

      expect(req.body).toEqual({ name: 'café' });
    });

    it('should reject more parameters than parameterLimit with 413', async () => {
      const request = await startServer(urlencoded({ parameterLimit: 2 }));

      const atLimit = await request({ headers: FORM_TYPE, body: 'a=1&b=2' });
      const overLimit = await request({
        headers: FORM_TYPE,
        body: 'a=1&b=2&c=3',
      });

      expect(atLimit.req.body).toEqual({ a: '1', b: '2' });
      expect(overLimit.status).toBe(413);
      expectHttpError(overLimit.error, 413, 'parameters.too.many');
    });

    describe('array indices', () => {
      it('should accept a list with an index per element', async () => {
        const body = Array.from(
          { length: 1000 },
          (_, i) => `items[${i}][name]=n${i}`,
        ).join('&');

        const { status, req } = await send(
          urlencoded({ extended: true, limit: '1mb' }),
          {
            headers: FORM_TYPE,
            body,
          },
        );

        expect(status).toBe(200);
        expect(req.body.items).toHaveLength(1000);
        expect(req.body.items[999]).toEqual({ name: 'n999' });
      });

      it('should accept a two-dimensional list', async () => {
        const body = Array.from({ length: 900 }, (_, i) => {
          const [row, column] = [Math.floor(i / 30), i % 30];
          return `m[${row}][${column}]=${i}`;
        }).join('&');

        const { status, req } = await send(urlencoded({ extended: true }), {
          headers: FORM_TYPE,
          body,
        });

        expect(status).toBe(200);
        expect(req.body.m[29][29]).toBe('899');
      });

      it('should accept a short form keyed by numeric ids', async () => {
        const body = Array.from(
          { length: 50 },
          (_, i) => `orders[${5001 + i}][lines][${7001 + i}][quantity]=${i}`,
        ).join('&');

        const { status, req } = await send(urlencoded({ extended: true }), {
          headers: FORM_TYPE,
          body,
        });

        expect(status).toBe(200);
        expect(Object.keys(req.body.orders)).toHaveLength(50);
        expect(req.body.orders[5050].lines[7050]).toEqual({ quantity: '49' });
      });

      it.each([
        { parameterLimit: 100, keys: 1 },
        { parameterLimit: 10_000, keys: 4 },
      ])(
        'should reject short keys that nest large indices with 413 (parameterLimit: $parameterLimit)',
        async ({ parameterLimit, keys }) => {
          const body = Array.from(
            { length: keys },
            (_, i) => `k${i}${'[999]'.repeat(32)}=1`,
          ).join('&');

          const { status, error } = await send(
            urlencoded({ extended: true, parameterLimit }),
            { headers: FORM_TYPE, body },
          );

          expect(status).toBe(413);
          expectHttpError(error, 413, 'parameters.too.many');
        },
      );

      it('should reject a form whose indices ask for too many array slots with 413', async () => {
        const body = Array.from(
          { length: 1000 },
          (_, i) => `k${i}${'[999]'.repeat(10)}=1`,
        ).join('&');

        const { status, error } = await send(urlencoded({ extended: true }), {
          headers: FORM_TYPE,
          body,
        });

        expect(status).toBe(413);
        expectHttpError(error, 413, 'parameters.too.many');
      });

      it('should count percent-encoded brackets', async () => {
        const body = Array.from(
          { length: 1000 },
          (_, i) => `k${i}${'%5B999%5D'.repeat(10)}=1`,
        ).join('&');

        const { status } = await send(urlencoded({ extended: true }), {
          headers: FORM_TYPE,
          body,
        });

        expect(status).toBe(413);
      });
    });

    it('should default parameterLimit to 1000', async () => {
      const params = (count: number) =>
        Array.from({ length: count }, (_, i) => `p${i}=${i}`).join('&');
      const request = await startServer(urlencoded());

      const atLimit = await request({ headers: FORM_TYPE, body: params(1000) });
      const overLimit = await request({
        headers: FORM_TYPE,
        body: params(1001),
      });

      expect(Object.keys(atLimit.req.body)).toHaveLength(1000);
      expect(overLimit.status).toBe(413);
    });

    it('should reject nesting deeper than depth with 400', async () => {
      const request = await startServer(
        urlencoded({ extended: true, depth: 1 }),
      );

      const atDepth = await request({ headers: FORM_TYPE, body: 'a[b]=1' });
      const tooDeep = await request({ headers: FORM_TYPE, body: 'a[b][c]=1' });

      expect(atDepth.req.body).toEqual({ a: { b: '1' } });
      expect(tooDeep.status).toBe(400);
      expectHttpError(tooDeep.error, 400, 'querystring.parse.rangeError');
    });

    it('should default depth to 32', async () => {
      const request = await startServer(urlencoded({ extended: true }));

      const atDepth = await request({
        headers: FORM_TYPE,
        body: `a${'[b]'.repeat(32)}=1`,
      });
      const tooDeep = await request({
        headers: FORM_TYPE,
        body: `a${'[b]'.repeat(33)}=1`,
      });

      expect(atDepth.status).toBe(200);
      expect(tooDeep.status).toBe(400);
    });
  });

  describe('text', () => {
    it('should drop a UTF-8 byte order mark', async () => {
      const { req } = await send(text(), {
        headers: TEXT_TYPE,
        body: '\uFEFFhello',
      });

      expect(req.body).toBe('hello');
    });

    it('should read a text/plain body into a string', async () => {
      const { req } = await send(text(), {
        headers: TEXT_TYPE,
        body: Buffer.from('héllo', 'utf8'),
      });

      expect(req.body).toBe('héllo');
    });

    it('should skip other media types by default', async () => {
      const { req } = await send(text(), {
        headers: { 'content-type': 'text/html' },
        body: '<p>hello</p>',
      });

      expect(req.body).toBeUndefined();
    });

    it.each([
      ['latin1', Buffer.from('café', 'latin1'), 'café'],
      ['windows-1252', Buffer.from([0x80, 0x20, 0x35]), '€ 5'],
      [
        'cp1252',
        Buffer.from(Array.from({ length: 32 }, (_, i) => 0x80 + i)),
        '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ',
      ],
    ])('should decode the %s charset', async (charset, body, expected) => {
      const { req } = await send(text(), {
        headers: { 'content-type': `text/plain; charset=${charset}` },
        body,
      });

      expect(req.body).toBe(expected);
    });

    it('should fall back to defaultCharset', async () => {
      const { req } = await send(text({ defaultCharset: 'latin1' }), {
        headers: TEXT_TYPE,
        body: Buffer.from('café', 'latin1'),
      });

      expect(req.body).toBe('café');
    });
  });

  describe('raw', () => {
    it('should read an application/octet-stream body into a Buffer', async () => {
      const bytes = Buffer.from([0x00, 0x01, 0xfe, 0xff]);

      const { req } = await send(raw(), { headers: BINARY_TYPE, body: bytes });

      expect(Buffer.isBuffer(req.body)).toBe(true);
      expect(req.body).toEqual(bytes);
    });

    it('should skip other media types by default', async () => {
      const { req } = await send(raw(), { headers: TEXT_TYPE, body: 'hello' });

      expect(req.body).toBeUndefined();
    });
  });

  // With chunked transfer encoding the client decides the size of the chunks,
  // and Node.js emits each of them as a Buffer of its own
  describe('with a body sent in small chunks', () => {
    it('should parse the body', async () => {
      const body = Buffer.from(JSON.stringify({ title: 'a'.repeat(20000) }));

      const { status, req } = await send(json(), {
        headers: JSON_TYPE,
        body: Array.from(body, byte => Buffer.of(byte)),
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ title: 'a'.repeat(20000) });
    });

    it('should still reject a body that goes past the limit with 413, and let go of its chunks', async () => {
      const clear = vi.spyOn(BodyChunks.prototype, 'clear');

      const { status, error } = await send(raw({ limit: 1000 }), {
        headers: BINARY_TYPE,
        body: Array.from({ length: 1001 }, () => Buffer.of(0x61)),
      });

      expect(status).toBe(413);
      expectHttpError(error, 413, 'entity.too.large');
      expect(error).toMatchObject({ limit: 1000, received: 1001 });
      expect(clear).toHaveBeenCalledOnce();
      clear.mockRestore();
    });
  });

  describe('with a compressed body', () => {
    afterEach(() => vi.restoreAllMocks());

    it('should read a body sent in small chunks in full before decoding it, in a single write', async () => {
      const transform = vi.spyOn(Gunzip.prototype as any, '_transform');
      const body = gzipSync(JSON.stringify({ title: 'a'.repeat(2000) }), {
        level: 0,
      });

      const { status, req } = await send(json(), {
        headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
        body: Array.from(body, byte => Buffer.of(byte)),
      });

      expect(status).toBe(200);
      expect(req.body).toEqual({ title: 'a'.repeat(2000) });
      // Besides the empty chunk zlib flushes with
      const writes = transform.mock.calls.filter(
        ([chunk]) => (chunk as Buffer).length > 0,
      );
      expect(writes).toHaveLength(1);
      expect((writes[0][0] as Buffer).length).toBe(body.length);
    });

    it('should reject a body whose compressed size is past the limit with 413 before decoding it', async () => {
      // Empty gzip members, which decode to nothing
      const body = Buffer.concat(
        Array.from({ length: 4000 }, () => gzipSync('')),
      );
      const transform = vi.spyOn(Gunzip.prototype as any, '_transform');

      const { status, error } = await send(raw({ limit: 1000 }), {
        headers: { ...BINARY_TYPE, 'content-encoding': 'gzip' },
        body: [body],
      });

      expect(status).toBe(413);
      expectHttpError(error, 413, 'entity.too.large');
      expect(error).toMatchObject({ limit: 1000 });
      expect(error.received).toBeGreaterThan(1000 + 1000 / 8 + 64 * 1024);
      expect(transform).not.toHaveBeenCalled();
    });

    it('should reject a body whose Content-Length is past the compressed limit with 413', async () => {
      const body = Buffer.concat(
        Array.from({ length: 4000 }, () => gzipSync('')),
      );

      const { status, error } = await send(raw({ limit: 1000 }), {
        headers: { ...BINARY_TYPE, 'content-encoding': 'gzip' },
        body,
      });

      expect(status).toBe(413);
      expect(error).toMatchObject({ limit: 1000, length: body.length });
    });

    it('should accept a compressed body larger than the limit that decodes within it', async () => {
      // Stored blocks: the compressed form is a little larger than the body
      const content = Buffer.alloc(1000, 0x61);
      const body = gzipSync(content, { level: 0 });
      expect(body.length).toBeGreaterThan(1000);

      const { status, req } = await send(raw({ limit: 1000 }), {
        headers: { ...BINARY_TYPE, 'content-encoding': 'gzip' },
        body,
      });

      expect(status).toBe(200);
      expect(req.body.equals(content)).toBe(true);
    });

    it.each([
      ['decodes', gzipSync('{"a":1}'), 200],
      ['is corrupt', Buffer.from('not gzip at all'), 400],
      ['inflates past the limit', gzipSync(`[${'0,'.repeat(1000)}0]`), 413],
    ])(
      'should give the decoder slot back when the body %s',
      async (_, body, expected) => {
        const acquire = vi.spyOn(DecoderSlots.prototype, 'acquire');
        const release = vi.spyOn(DecoderSlots.prototype, 'release');

        const { status } = await send(json({ limit: 1000 }), {
          headers: { ...JSON_TYPE, 'content-encoding': 'gzip' },
          body,
        });

        expect(status).toBe(expected);
        expect(acquire).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
      },
    );
  });

  describe('DecoderSlots', () => {
    it('should start as many decodings as it has slots, and the others as slots are given back, in order', () => {
      const slots = new DecoderSlots(2);
      const started: number[] = [];

      for (let i = 0; i < 4; i++) {
        slots.acquire(() => started.push(i));
      }
      expect(started).toEqual([0, 1]);
      expect(slots.pending).toBe(2);

      slots.release();
      expect(started).toEqual([0, 1, 2]);
      slots.release();
      slots.release();
      slots.release();
      expect(started).toEqual([0, 1, 2, 3]);
      expect(slots.pending).toBe(0);

      // Every slot is free again
      slots.acquire(() => started.push(4));
      slots.acquire(() => started.push(5));
      slots.acquire(() => started.push(6));
      expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('should start a decoding that waited in the async context it asked for a slot in', () => {
      const slots = new DecoderSlots(1);
      const storage = new AsyncLocalStorage<string>();
      let store: string | undefined;

      storage.run('first', () => slots.acquire(() => {}));
      storage.run('second', () =>
        slots.acquire(() => (store = storage.getStore())),
      );
      storage.run('first', () => slots.release());

      expect(store).toBe('second');
    });
  });

  describe('BodyChunks', () => {
    const collect = (chunks: Buffer[]) => {
      const bodyChunks = new BodyChunks();
      for (const chunk of chunks) {
        bodyChunks.push(chunk);
      }
      return bodyChunks;
    };

    it('should merge runs of small chunks as they arrive', () => {
      const bytes = Buffer.alloc(100_000, 'a');
      const bodyChunks = collect(Array.from(bytes, byte => Buffer.of(byte)));

      // One Buffer per complete run of 256 chunks, and those of the last run
      expect(bodyChunks.count).toBe(
        Math.floor(100_000 / 256) + (100_000 % 256),
      );
      expect(bodyChunks.toBuffer().equals(bytes)).toBe(true);
    });

    it('should keep large chunks as they are', () => {
      const chunks = Array.from({ length: 300 }, (_, i) =>
        Buffer.alloc(16 * 1024, i),
      );
      const bodyChunks = collect(chunks);

      expect(bodyChunks.count).toBe(300);
      expect(bodyChunks.toBuffer().equals(Buffer.concat(chunks))).toBe(true);
    });

    it('should keep the bytes in order when small and large chunks are mixed', () => {
      const small = (from: number) =>
        Array.from({ length: 300 }, (_, i) => Buffer.from(`${from + i},`));
      const chunks = [
        ...small(0),
        Buffer.alloc(300 * 1024, 'x'),
        ...small(300),
        Buffer.alloc(2 * 1024, 'y'),
        ...small(600),
      ];

      const bodyChunks = collect(chunks);

      expect(bodyChunks.toBuffer().equals(Buffer.concat(chunks))).toBe(true);
    });

    it('should return a single chunk as it is', () => {
      const chunk = Buffer.from('{"a":1}');

      expect(collect([chunk]).toBuffer()).toBe(chunk);
      expect(collect([]).toBuffer()).toHaveLength(0);
    });

    it('should let go of its chunks once cleared', () => {
      const bodyChunks = collect(
        Array.from({ length: 1000 }, () => Buffer.of(0x61)),
      );

      bodyChunks.clear();

      expect(bodyChunks.count).toBe(0);
      expect(bodyChunks.toBuffer()).toHaveLength(0);
    });
  });

  // body-parser's regression tests for GHSA-27r3-jxmh-p828: since Node.js 11,
  // zlib ends a decompression stream as soon as the compressed frame is
  // complete, while the rest of the request keeps flowing into it
  describe('with trailing bytes after a compressed body', () => {
    const answerWithBody =
      (parser: Middleware, waitForRequest = false) =>
      (req: IncomingMessage, res: ServerResponse) =>
        parser(req, res, (error?: any) => {
          const reply = () => {
            res.statusCode = error ? (error.status ?? 500) : 200;
            res.end(error ? '' : JSON.stringify((req as any).body));
          };
          if (error || !waitForRequest) {
            return reply();
          }
          // Like a downstream middleware that waits for the whole request
          if (req.complete) {
            return reply();
          }
          req.once('end', reply);
          req.once('close', reply);
        });

    const post = (
      port: number,
      headers: http.OutgoingHttpHeaders,
      write: (request: http.ClientRequest) => void,
    ) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const request = http.request(
          { host: '127.0.0.1', port, method: 'POST', path: '/', headers },
          response => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', chunk => (text += chunk));
            response.on('end', () =>
              resolve({ status: response.statusCode!, text }),
            );
          },
        );
        request.on('error', reject);
        request.setTimeout(1000, () =>
          request.destroy(new Error('Timed out waiting for the response')),
        );
        write(request);
      });

    it('should finish the request when the decompressor finishes early', async () => {
      const first = Buffer.concat([deflateSync('{"a":1}'), Buffer.from([0])]);
      const trailing = Buffer.alloc(1024);
      let client!: http.ClientRequest;
      const server = http.createServer((req, res) =>
        answerWithBody(json(), true)(req, res),
      );
      server.on('request', req =>
        // The last bytes arrive once the parser has read the frame
        req.once('readable', () => setTimeout(() => client.end(trailing), 20)),
      );
      const port = await listen(server);

      const res = await post(
        port,
        {
          ...JSON_TYPE,
          'content-encoding': 'deflate',
          'content-length': first.length + trailing.length,
        },
        request => {
          client = request;
          request.write(first);
        },
      );

      expect(res.status).toBe(200);
      expect(res.text).toBe('{"a":1}');
    });

    it('should not crash on trailing bytes after a gzip body', async () => {
      const body = Buffer.concat([
        gzipSync('{"a":1}'),
        Buffer.from([0]),
        Buffer.alloc(100 * 1024, 0x58),
      ]);
      const port = await listen(http.createServer(answerWithBody(json())));

      const res = await post(
        port,
        {
          ...JSON_TYPE,
          'content-encoding': 'gzip',
          'content-length': body.length,
        },
        request => request.end(body),
      );
      // An error the decoder emits now must not end the process
      await new Promise(resolve => setTimeout(resolve, 200));

      expect(res.status).toBe(200);
      expect(res.text).toBe('{"a":1}');
    });

    it('should not crash when an unsupported charset rejects a compressed body', async () => {
      const body = Buffer.concat([
        gzipSync('{"a":1}'),
        Buffer.from([0]),
        Buffer.alloc(100 * 1024, 0x58),
      ]);
      const port = await listen(http.createServer(answerWithBody(json())));

      const res = await post(
        port,
        {
          'content-type': 'application/json; charset=utf-999',
          'content-encoding': 'gzip',
          'content-length': body.length,
        },
        request => request.end(body),
      );
      await new Promise(resolve => setTimeout(resolve, 200));

      expect(res.status).toBe(415);
    });
  });

  describe('when the client aborts mid-body', () => {
    /**
     * Sends the headers and part of the body over a raw socket, then destroys
     * it once the parser is reading the request.
     */
    async function abortMidBody(
      parser: Middleware,
      headers: string[],
      partialBody: Buffer,
    ) {
      let resolveNext!: (error: any) => void;
      const nextCalled = new Promise<any>(resolve => (resolveNext = resolve));
      const next = vi.fn((error?: any) => resolveNext(error));
      let resolveRequest!: (req: IncomingMessage) => void;
      const requestReceived = new Promise<IncomingMessage>(
        resolve => (resolveRequest = resolve),
      );
      const server = http.createServer((req, res) => {
        parser(req, res, next);
        resolveRequest(req);
      });
      const port = await listen(server);

      const socket = connect(port, '127.0.0.1');
      await once(socket, 'connect');
      socket.write(
        ['POST / HTTP/1.1', 'Host: 127.0.0.1', ...headers, '', ''].join('\r\n'),
      );
      socket.write(partialBody);
      const req = await requestReceived;
      socket.destroy();

      const error = await nextCalled;
      // Let any late "error"/"close" events of the request fire
      if (!req.destroyed) {
        await once(req, 'close');
      }
      await new Promise(resolve => setImmediate(resolve));
      return { error, next };
    }

    it('should call next() exactly once with a 400 error for an identity body', async () => {
      const { error, next } = await abortMidBody(
        json(),
        ['Content-Type: application/json', 'Content-Length: 100'],
        Buffer.from('{"name":'),
      );

      expect(next).toHaveBeenCalledTimes(1);
      expect(error).toMatchObject({
        status: 400,
        statusCode: 400,
        type: 'request.aborted',
      });
    });

    it('should call next() exactly once with a 400 error for a gzip body', async () => {
      const compressed = gzipSync(JSON.stringify({ name: 'x'.repeat(4096) }), {
        level: 0,
      });

      const { error, next } = await abortMidBody(
        json(),
        [
          'Content-Type: application/json',
          'Content-Encoding: gzip',
          `Content-Length: ${compressed.length}`,
        ],
        compressed.subarray(0, 64),
      );

      expect(next).toHaveBeenCalledTimes(1);
      expect(error).toMatchObject({
        status: 400,
        statusCode: 400,
        type: 'request.aborted',
      });
    });

    it('should call next() without an error when the client is already gone', async () => {
      // As when an asynchronous middleware runs before the parser
      let resolveNext!: (error: any) => void;
      const nextCalled = new Promise<any>(resolve => (resolveNext = resolve));
      const next = vi.fn((error?: any) => resolveNext(error));
      let resolveRequest!: () => void;
      const requestReceived = new Promise<void>(
        resolve => (resolveRequest = resolve),
      );
      const server = http.createServer((req, res) => {
        req.once('close', () => setImmediate(() => json()(req, res, next)));
        resolveRequest();
      });
      const port = await listen(server);

      const socket = connect(port, '127.0.0.1');
      await once(socket, 'connect');
      socket.write(
        [
          'POST / HTTP/1.1',
          'Host: 127.0.0.1',
          'Content-Type: application/json',
          'Content-Length: 100',
          '',
          '{"name":',
        ].join('\r\n'),
      );
      await requestReceived;
      socket.destroy();

      const error = await nextCalled;
      await new Promise(resolve => setImmediate(resolve));
      expect(next).toHaveBeenCalledTimes(1);
      expect(error).toBeUndefined();
    });
  });

  describe('in an AsyncLocalStorage store', () => {
    // The events of a request body are emitted in the async context of its
    // socket, not of the middleware that reads it
    const storage = new AsyncLocalStorage<string>();

    /**
     * Runs `parser` in a store, as a request hook or an earlier middleware
     * enters one, and records the store `next()` is called in.
     */
    function inStore(parser: Middleware) {
      const stores: Array<string | undefined> = [];
      const middleware: Middleware = (req, res, next) =>
        storage.run('request', () =>
          parser(req, res, (error?: any) => {
            stores.push(storage.getStore());
            next(error);
          }),
        );
      return { middleware, stores };
    }

    it.each([
      { name: 'json', parser: json(), headers: JSON_TYPE },
      { name: 'urlencoded', parser: urlencoded(), headers: FORM_TYPE },
      { name: 'text', parser: text(), headers: TEXT_TYPE },
      { name: 'raw', parser: raw(), headers: BINARY_TYPE },
    ])(
      'should call next() in that store once the body is read ($name)',
      async ({ parser, headers }) => {
        const { middleware, stores } = inStore(parser);

        const { status } = await send(middleware, {
          headers,
          body: ['{"name":', '"nest"}'],
        });

        expect(status).toBe(200);
        expect(stores).toEqual(['request']);
      },
    );

    it('should call next() in that store with the error that ends the read', async () => {
      const { middleware, stores } = inStore(raw({ limit: 10 }));

      const { status } = await send(middleware, {
        headers: BINARY_TYPE,
        body: ['012345', '678901'],
      });

      expect(status).toBe(413);
      expect(stores).toEqual(['request']);
    });
  });
});
