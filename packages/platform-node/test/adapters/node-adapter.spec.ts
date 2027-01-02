import {
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  Logger,
  type NestApplicationOptions,
  NotFoundException,
  RequestMethod,
  StreamableFile,
  UnauthorizedException,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import { LegacyRouteConverter } from '@nestjs/core/internal';
import {
  NodeAdapter,
  NodeRequest,
  NodeResponse,
  NodeRouter,
} from '@nestjs/platform-node';
import { EventEmitter, once } from 'events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import * as http from 'http';
import createHttpError from 'http-errors';
import * as https from 'https';
import * as net from 'net';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';

type StreamableHandlerResponse = Parameters<StreamableFile['errorHandler']>[1];
type Next = (err?: unknown) => void;

// A throwaway self-signed certificate (CN=localhost), shared with the TLS
// tests of the microservices package
const key = readFileSync(
  new URL(
    '../../../../integration/microservices/src/tcp-tls/privkey.pem',
    import.meta.url,
  ),
);
const cert = readFileSync(
  new URL(
    '../../../../integration/microservices/src/tcp-tls/ca.cert.pem',
    import.meta.url,
  ),
);

interface TestResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

interface TestRequestOptions {
  method?: string;
  path?: string;
  headers?: http.OutgoingHttpHeaders;
  body?: string | Buffer;
  agent?: http.Agent | false;
}

/**
 * Sends a request to the IPv4 loopback. Unlike "fetch()", the path is sent
 * as is (no "../" resolution), and the raw response headers are returned.
 * Each request opens its own connection, closed after the response.
 */
function request(
  port: number,
  options: TestRequestOptions = {},
): Promise<TestResponse> {
  const { method = 'GET', path = '/', headers, body, agent = false } = options;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers, agent },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body: buffer,
            text: buffer.toString(),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

describe('NodeAdapter', () => {
  let adapter: NodeAdapter;

  const startServer = async (options: NestApplicationOptions = {}) => {
    adapter.initHttpServer(options);
    await new Promise<void>(resolve =>
      adapter.listen(0, '127.0.0.1', () => resolve()),
    );
    return (adapter.getHttpServer().address() as AddressInfo).port;
  };

  beforeEach(() => {
    adapter = new NodeAdapter();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    adapter.getHttpServer()?.closeAllConnections();
    await adapter.close();
  });

  describe('getType', () => {
    it('should return "node"', () => {
      expect(adapter.getType()).toBe('node');
    });
  });

  describe('isRouteOrderSensitive', () => {
    it('should return false, as routes are matched by specificity', async () => {
      expect(adapter.isRouteOrderSensitive()).toBe(false);

      const port = await startServer();
      adapter.get('/users/:id', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'by id'),
      );
      adapter.get('/users/me', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'me'),
      );

      expect((await request(port, { path: '/users/me' })).text).toBe('me');
      expect((await request(port, { path: '/users/1' })).text).toBe('by id');
    });

    it('should warn about a route another one keeps from some of its paths', () => {
      const warn = vi
        .spyOn((adapter as any).logger, 'warn')
        .mockImplementation(() => {});
      const noop = () => {};

      adapter.get('/accounts/:name@:host', noop);
      adapter.get('/accounts/:id', noop);
      expect(warn).not.toHaveBeenCalled();

      adapter.get('/accounts/:name@:host/:tab', noop);
      adapter.get('/accounts/:id/settings', noop);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        'Route "GET /accounts/:name@:host/:tab" may not be reached for the paths that "GET /accounts/:id/settings" also matches, which go to the latter. Give one of the two routes a path the other cannot match.',
      );
    });
  });

  describe('getRouteMatchingOptions', () => {
    it('should match paths case-sensitively and ignore a trailing slash, as the router does', async () => {
      expect(adapter.getRouteMatchingOptions()).toEqual({
        caseSensitive: true,
        ignoreTrailingSlash: true,
        maxParamLength: 100,
      });
      expect(
        new NodeAdapter({ maxParamLength: 200 }).getRouteMatchingOptions()
          .maxParamLength,
      ).toBe(200);

      const port = await startServer();
      adapter.get('/users/login', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'login'),
      );
      adapter.get('/users/:id', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'by id'),
      );

      expect((await request(port, { path: '/users/login/' })).text).toBe(
        'login',
      );
      expect((await request(port, { path: '/users/LOGIN' })).text).toBe(
        'by id',
      );
    });
  });

  describe('getInstance', () => {
    it('should return the router, a callable request listener', async () => {
      const router = adapter.getInstance<NodeRouter>();
      expect(router).toBeInstanceOf(NodeRouter);
      expect(typeof router).toBe('function');

      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'from the router'),
      );
      const server = http.createServer(router);
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );
      try {
        const res = await request((server.address() as AddressInfo).port);
        expect(res.text).toBe('from the router');
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    });

    it('should return the router given to the constructor', () => {
      const router = new NodeRouter(() => {});

      expect(new NodeAdapter(router).getInstance()).toBe(router);
    });
  });

  describe('res.sendFile() errors without a callback', () => {
    let dir: string;
    let port: number;
    let errors: unknown[];

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'nest-adapter-send-file-'));
      mkdirSync(join(dir, 'sub'));
      errors = [];
      port = await startServer();
      adapter.get('/:name', (req: NodeRequest, res: NodeResponse) =>
        res.sendFile(join(dir, req.params.name)),
      );
      adapter.setErrorHandler(
        (err: any, req: NodeRequest, res: NodeResponse, next: Next) => {
          errors.push(err);
          const status = err.getStatus?.() ?? err.statusCode;
          adapter.reply(res, { status }, status);
        },
      );
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('should hand a missing file to the error handlers, as Express does through next()', async () => {
      const res = await request(port, { path: '/nope.txt' });

      expect(res.status).toBe(404);
      expect(errors).toHaveLength(1);
      expect((errors[0] as any).code).toBe('ENOENT');
    });

    it('should answer a directory like an unmatched route', async () => {
      const res = await request(port, { path: '/sub' });

      expect(res.status).toBe(404);
      expect(errors[0]).toBeInstanceOf(NotFoundException);
      expect((errors[0] as NotFoundException).message).toBe('Cannot GET /sub');
    });
  });

  describe('res.sendFile() callbacks that fail', () => {
    let dir: string;
    let port: number;
    let errors: unknown[];
    let calls: number;

    const serve = async (callback: (err?: Error) => unknown) => {
      port = await startServer();
      adapter.get('/:name', (req: NodeRequest, res: NodeResponse) => {
        calls++;
        res.sendFile(join(dir, req.params.name), callback);
      });
      adapter.setErrorHandler(
        (err: any, req: NodeRequest, res: NodeResponse, next: Next) => {
          errors.push(err);
          const status = err.getStatus?.() ?? 500;
          adapter.reply(res, { status }, status);
        },
      );
    };

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'nest-adapter-send-file-'));
      errors = [];
      calls = 0;
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      [
        'throws',
        (err?: Error) => {
          if (err) {
            throw new NotFoundException('There is no such file');
          }
        },
      ],
      [
        'rejects with',
        async (err?: Error) => {
          if (err) {
            throw new NotFoundException('There is no such file');
          }
        },
      ],
    ])(
      'should hand the exception a callback %s to the error handlers',
      async (_, callback) => {
        await serve(callback);

        const res = await request(port, { path: '/nope.txt' });

        expect(res.status).toBe(404);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(NotFoundException);
      },
    );

    it.each([undefined, 'route', 'router'])(
      'should not route the request again when a callback throws %s',
      async thrown => {
        await serve(err => {
          if (err) {
            throw thrown;
          }
        });

        const res = await request(port, { path: '/nope.txt' });

        expect(res.status).toBe(500);
        expect(calls).toBe(1);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(Error);
      },
    );
  });

  describe('error handlers that fail as well', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'nest-adapter-error-page-'));
      writeFileSync(join(dir, 'error.html'), '<p>Something went wrong</p>');
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('should not run an error handler again for an error it raised itself', async () => {
      // e.g. a catch-all exception filter answering with an error page through
      // res.sendFile(), for a range that the page cannot satisfy either
      const port = await startServer();
      const page = join(dir, 'error.html');
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        res.sendFile(page),
      );
      let calls = 0;
      adapter.setErrorHandler(
        (err: unknown, req: NodeRequest, res: NodeResponse, next: Next) => {
          if (++calls > 10) {
            // Ends the loop of an adapter that starts over with this handler
            return adapter.reply(res, 'loop', 508);
          }
          res.sendFile(page);
        },
      );

      const res = await request(port, { headers: { range: 'bytes=99999-' } });

      expect(res.status).toBe(416);
      expect(calls).toBe(1);
    });

    it('should still run the error handlers registered after it', async () => {
      const port = await startServer();
      const page = join(dir, 'error.html');
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        res.sendFile(page),
      );
      const seen: string[] = [];
      adapter.setErrorHandler(
        (err: unknown, req: NodeRequest, res: NodeResponse, next: Next) => {
          seen.push('error page');
          res.sendFile(page);
        },
      );
      adapter.setErrorHandler(
        (err: any, req: NodeRequest, res: NodeResponse, next: Next) => {
          seen.push('fallback');
          adapter.reply(res, { status: err.statusCode }, err.statusCode);
        },
      );

      const res = await request(port, { headers: { range: 'bytes=99999-' } });

      expect(res.status).toBe(416);
      expect(JSON.parse(res.text)).toEqual({ status: 416 });
      expect(seen).toEqual(['error page', 'fallback']);
    });
  });

  describe('inject', () => {
    it('should reset a response that fails once its headers are sent', async () => {
      // No error handler answers it, so finalHandler() destroys the socket, as
      // a client of a listening server sees the connection close
      adapter.initHttpServer({});
      adapter.get('/', (req: NodeRequest, res: NodeResponse, next: Next) => {
        res.writeHead(200);
        res.write('partial');
        next(new Error('broken'));
      });

      await expect(adapter.inject('/')).rejects.toMatchObject({
        code: 'LIGHT_ECONNRESET',
      });
    });
  });

  describe('trustProxy and querystringParser options', () => {
    it('should give the requests of the server the behavior they set', async () => {
      adapter = new NodeAdapter({
        trustProxy: 'loopback',
        querystringParser: str => ({ raw: str }),
      });
      const port = await startServer();
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, {
          ip: req.ip,
          query: req.query,
          // What host-filtered routes match
          hostname: adapter.getRequestHostname(req),
        }),
      );

      const res = await request(port, {
        path: '/?a=1',
        headers: {
          'x-forwarded-for': '203.0.113.7',
          'x-forwarded-host': 'example.com',
        },
      });

      expect(JSON.parse(res.text)).toEqual({
        ip: '203.0.113.7',
        query: { raw: 'a=1' },
        hostname: 'example.com',
      });
    });

    it('should apply them to the requests of another server the router handles', async () => {
      adapter = new NodeAdapter({ trustProxy: true });
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, { ip: req.ip }),
      );
      // e.g. a second server for another port, as for HTTP and HTTPS
      const other = http.createServer(adapter.getInstance());
      await new Promise<void>(resolve =>
        other.listen(0, '127.0.0.1', () => resolve()),
      );

      try {
        const res = await request((other.address() as AddressInfo).port, {
          headers: { 'x-forwarded-for': '203.0.113.7' },
        });

        expect(JSON.parse(res.text)).toEqual({ ip: '203.0.113.7' });
      } finally {
        await new Promise(resolve => other.close(resolve));
      }
    });

    it('should leave the requests of an adapter without them NodeRequests', async () => {
      const port = await startServer();
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, {
          exactlyNodeRequest:
            Object.getPrototypeOf(req) === NodeRequest.prototype,
        }),
      );

      const res = await request(port);

      expect(JSON.parse(res.text)).toEqual({ exactlyNodeRequest: true });
    });
  });

  describe('maxParamLength option', () => {
    const byId = (req: NodeRequest, res: NodeResponse) =>
      adapter.reply(res, { length: req.params.id.length });

    it('should answer a parameter over 100 characters with a 414 from the not-found handler', async () => {
      const port = await startServer();
      const errors: unknown[] = [];
      adapter.get('/users/:id', byId);
      adapter.setNotFoundHandler((req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'not found', 404),
      );
      adapter.setErrorHandler(
        (err: any, req: NodeRequest, res: NodeResponse, next: Next) => {
          errors.push(err);
          adapter.reply(
            res,
            { statusCode: err.statusCode, message: err.message },
            err.statusCode,
          );
        },
      );

      const ok = await request(port, { path: `/users/${'x'.repeat(100)}` });
      const tooLong = await request(port, {
        path: `/users/${'x'.repeat(101)}`,
      });
      const missing = await request(port, {
        path: `/posts/${'x'.repeat(101)}`,
      });

      expect(JSON.parse(ok.text)).toEqual({ length: 100 });
      expect(tooLong.status).toBe(414);
      expect(JSON.parse(tooLong.text)).toEqual({
        statusCode: 414,
        message: 'Route parameter too long',
      });
      expect(missing.status).toBe(404);
      expect(errors).toHaveLength(1);
    });

    it('should answer with a 414 without a not-found handler too', async () => {
      const port = await startServer();
      adapter.get('/users/:id', byId);

      const res = await request(port, { path: `/users/${'x'.repeat(101)}` });

      expect(res.status).toBe(414);
    });

    it('should take the limit from the constructor options', async () => {
      adapter = new NodeAdapter({ maxParamLength: 200 });
      const port = await startServer();
      adapter.get('/users/:id', byId);

      const ok = await request(port, { path: `/users/${'x'.repeat(150)}` });
      const tooLong = await request(port, {
        path: `/users/${'x'.repeat(201)}`,
      });

      expect(JSON.parse(ok.text)).toEqual({ length: 150 });
      expect(tooLong.status).toBe(414);
    });

    it('should throw for an invalid limit', () => {
      expect(() => new NodeAdapter({ maxParamLength: 0 })).toThrow(TypeError);
    });
  });

  describe('reply', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    const replyWith = (
      body: unknown,
      statusCode?: number,
      prepare?: (res: NodeResponse) => void,
      requestOptions: TestRequestOptions = {},
    ) => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
        prepare?.(res);
        adapter.reply(res, body, statusCode);
      });
      return request(port, requestOptions);
    };

    it.each([
      ['an object', { ok: true }, '{"ok":true}'],
      ['a string', 'hello', 'hello'],
    ])(
      'should leave out the Content-Length when the Transfer-Encoding is set, for %s',
      async (_kind, body, text) => {
        const res = await replyWith(body, undefined, response =>
          response.setHeader('Transfer-Encoding', 'chunked'),
        );

        expect(res.headers['transfer-encoding']).toBe('chunked');
        expect(res.headers['content-length']).toBeUndefined();
        expect(res.text).toBe(text);
      },
    );

    it('should leave out the Content-Length of a stream that has one, when the Transfer-Encoding is set', async () => {
      const res = await replyWith(
        new StreamableFile(Readable.from(['hello world']), { length: 11 }),
        undefined,
        response => response.setHeader('Transfer-Encoding', 'chunked'),
      );

      expect(res.headers['transfer-encoding']).toBe('chunked');
      expect(res.headers['content-length']).toBeUndefined();
      expect(res.text).toBe('hello world');
    });

    it('should send an object as JSON, with its exact byte length', async () => {
      const body = { name: 'zażółć gęślą jaźń', tags: ['ü', 'ß'] };
      const json = JSON.stringify(body);

      const res = await replyWith(body);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(res.headers['content-length']).toBe(
        String(Buffer.byteLength(json)),
      );
      expect(JSON.parse(res.text)).toEqual(body);
    });

    it('should send an array as JSON', async () => {
      const res = await replyWith([1, 'two', { three: 3 }]);

      expect(res.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(JSON.parse(res.text)).toEqual([1, 'two', { three: 3 }]);
    });

    it('should send a string as plain text, with its exact byte length', async () => {
      const body = 'Witaj, świecie! 👋';

      const res = await replyWith(body);

      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.headers['content-length']).toBe(
        String(Buffer.byteLength(body)),
      );
      expect(res.text).toBe(body);
    });

    it.each([
      [42, '42'],
      [false, 'false'],
    ])('should send the primitive %j as text', async (body, expected) => {
      const res = await replyWith(body);

      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.text).toBe(expected);
    });

    it.each([
      ['a Buffer', Buffer.from([0x00, 0xff, 0x10, 0x80])],
      ['a Uint8Array', new Uint8Array([0x00, 0xff, 0x10, 0x80])],
      [
        'another typed array, as Fastify does',
        new Uint16Array(new Uint8Array([0x00, 0xff, 0x10, 0x80]).buffer),
      ],
      [
        'a DataView, as Fastify does',
        new DataView(new Uint8Array([7, 0x00, 0xff, 0x10, 0x80]).buffer, 1, 4),
      ],
      ['an ArrayBuffer', new Uint8Array([0x00, 0xff, 0x10, 0x80]).buffer],
    ])('should send %s as binary data', async (_, body) => {
      const res = await replyWith(body);

      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['content-length']).toBe('4');
      expect(res.body).toEqual(Buffer.from([0x00, 0xff, 0x10, 0x80]));
    });

    it.each([undefined, null])(
      'should send an empty response when the body is %s',
      async body => {
        const res = await replyWith(body);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBeUndefined();
        expect(res.body).toHaveLength(0);
      },
    );

    it('should apply the given status code', async () => {
      const res = await replyWith({ created: true }, 201);

      expect(res.status).toBe(201);
      expect(JSON.parse(res.text)).toEqual({ created: true });
    });

    it('should keep the status code set earlier when none is given', async () => {
      const res = await replyWith('accepted', undefined, response => {
        response.statusCode = 202;
      });

      expect(res.status).toBe(202);
    });

    it('should apply falsy status codes instead of dropping them', () => {
      // "0" and "NaN" are falsy, but they were still passed in. Forwarding them
      // lets Node.js reject the value, whereas skipping them would send the
      // body with the status set before the handler ran (200/201).
      for (const statusCode of [0, NaN]) {
        const response = {
          statusCode: 200,
          end: vi.fn(),
          send: NodeResponse.prototype.send,
        };

        adapter.reply(response as any, undefined, statusCode);

        expect(response.statusCode).toBe(statusCode);
      }
    });

    describe.each(['unwrapped', 'send', 'json'] as const)(
      'with %s response methods',
      method => {
        it.each([
          ['<p>zażółć</p>', 'text/html'],
          [{ name: 'Grüß' }, 'application/json'],
        ])(
          'should add the charset to a native Content-Type for %j',
          async (body, contentType) => {
            const text = typeof body === 'string' ? body : JSON.stringify(body);
            const res = await replyWith(body, undefined, response => {
              response.setHeader('Content-Type', contentType);
              if (method !== 'unwrapped') {
                vi.spyOn(response, method);
              }
            });

            expect(res.status).toBe(200);
            expect(res.headers['content-type']).toBe(
              `${contentType}; charset=utf-8`,
            );
            expect(res.headers['content-length']).toBe(
              String(Buffer.byteLength(text)),
            );
            expect(res.text).toBe(text);
          },
        );
      },
    );

    it('should normalize the Content-Type set while serializing the body', async () => {
      let response: NodeResponse;
      const body = {
        toJSON() {
          response.setHeader('Content-Type', 'text/plain');
          return { name: 'Grüß' };
        },
      };

      const res = await replyWith(body, undefined, res => (response = res));

      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.text).toBe('{"name":"Grüß"}');
    });

    it.each([
      ['a string', '<p>zażółć</p>', 'text/html; charset=utf-8'],
      ['an object', { data: [] }, 'application/vnd.api+json'],
      ['a Buffer', Buffer.from('%PDF-1.7'), 'application/pdf'],
      ['a Buffer with a text type', Buffer.from('Hi'), 'text/html'],
      ['an explicit charset', 'Hi', 'text/html; Charset=latin1'],
      ['a raw extension', 'Hi', 'html'],
    ])(
      'should keep the Content-Type set by the handler for %s',
      async (_, body, contentType) => {
        const payload = Buffer.isBuffer(body)
          ? body
          : typeof body === 'string'
            ? body
            : JSON.stringify(body);

        const res = await replyWith(body, undefined, response =>
          response.setHeader('Content-Type', contentType),
        );

        expect(res.headers['content-type']).toBe(contentType);
        expect(res.headers['content-length']).toBe(
          String(Buffer.byteLength(payload)),
        );
      },
    );

    it('should send an error body as JSON when the Content-Type is not JSON, and warn', async () => {
      const warn = vi
        .spyOn((adapter as any).logger, 'warn')
        .mockImplementation(() => {});
      const body = { statusCode: 400, message: 'Oops' };

      const res = await replyWith(body, 400, response =>
        response.setHeader('Content-Type', 'text/html'),
      );

      expect(res.status).toBe(400);
      // As Express' res.json() ends up sending it
      expect(res.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(JSON.parse(res.text)).toEqual(body);
      expect(warn).toHaveBeenCalledOnce();
    });

    it.each([
      ['application/json; charset=utf-8', 'application/json; charset=utf-8'],
      ['application/problem+json', 'application/problem+json'],
      [
        'application/vnd.api+json; charset=utf-8',
        'application/vnd.api+json; charset=utf-8',
      ],
      ['Application/JSON', 'Application/JSON; charset=utf-8'],
    ])(
      'should keep the "%s" JSON Content-Type for error bodies',
      async (contentType, sent) => {
        const warn = vi
          .spyOn((adapter as any).logger, 'warn')
          .mockImplementation(() => {});

        const res = await replyWith(
          { statusCode: 400, message: 'Oops' },
          400,
          response => response.setHeader('Content-Type', contentType),
        );

        expect(res.headers['content-type']).toBe(sent);
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it('should send a JSON Content-Type for error bodies without a "statusCode"', async () => {
      const warn = vi
        .spyOn((adapter as any).logger, 'warn')
        .mockImplementation(() => {});
      // A custom HttpException body, e.g. new HttpException({ ... }, 404)
      const body = { status: 404, error: '<img src=x onerror=alert(1)>' };

      const res = await replyWith(body, 404, response =>
        response.setHeader('Content-Type', 'text/html'),
      );

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(JSON.parse(res.text)).toEqual(body);
      expect(warn).toHaveBeenCalledOnce();
    });

    it('should keep the Content-Type of a text body sent with an error status', async () => {
      const res = await replyWith('<h1>Not found</h1>', 404, response =>
        response.setHeader('Content-Type', 'text/html'),
      );

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.text).toBe('<h1>Not found</h1>');
    });

    it('should send the standard body of the status for an Error body', async () => {
      const error = Object.assign(new Error('invalid signature'), {
        config: { headers: { authorization: 'Bearer secret' } },
      });
      const exception = new UnauthorizedException(error);

      const res = await replyWith(exception.getResponse(), 401);

      expect(res.status).toBe(401);
      expect(JSON.parse(res.text)).toEqual({
        statusCode: 401,
        message: 'Unauthorized',
      });
      expect(res.text).not.toContain('secret');
    });

    it('should send the Content-Length but no body in answer to HEAD requests', async () => {
      const body = { hello: 'świat' };

      const res = await replyWith(body, undefined, undefined, {
        method: 'HEAD',
      });

      expect(res.status).toBe(200);
      expect(res.headers['content-length']).toBe(
        String(Buffer.byteLength(JSON.stringify(body))),
      );
      expect(res.body).toHaveLength(0);
    });

    it.each([204, 304])(
      'should send a %i response with no body, Content-Type or Content-Length',
      async statusCode => {
        const res = await replyWith(
          { message: 'ignored' },
          statusCode,
          response => response.setHeader('Content-Type', 'application/json'),
        );

        expect(res.status).toBe(statusCode);
        expect(res.headers['content-type']).toBeUndefined();
        expect(res.headers['content-length']).toBeUndefined();
        expect(res.headers['transfer-encoding']).toBeUndefined();
        expect(res.body).toHaveLength(0);
      },
    );

    it.each([204, 205, 304])(
      'should send a %i response without a body and without the Content-Type set before',
      async statusCode => {
        const res = await replyWith(undefined, statusCode, response =>
          response.setHeader('Content-Type', 'application/json'),
        );

        expect(res.status).toBe(statusCode);
        expect(res.headers['content-type']).toBeUndefined();
        expect(res.body).toHaveLength(0);
      },
    );

    it('should send a 205 response with no body or Content-Type, and a zero Content-Length', async () => {
      const res = await replyWith({ message: 'ignored' }, 205, response =>
        response.setHeader('Content-Type', 'application/json'),
      );

      expect(res.status).toBe(205);
      expect(res.headers['content-type']).toBeUndefined();
      expect(res.headers['content-length']).toBe('0');
      expect(res.body).toHaveLength(0);
    });

    it.each([204, 304])(
      'should send a %i response with no body, Content-Type or Content-Length for a StreamableFile',
      async statusCode => {
        const source = Readable.from(['abcd']);

        const res = await replyWith(
          new StreamableFile(source, { type: 'text/csv', length: 4 }),
          statusCode,
        );

        expect(res.status).toBe(statusCode);
        expect(res.headers['content-type']).toBeUndefined();
        expect(res.headers['content-length']).toBeUndefined();
        expect(res.body).toHaveLength(0);
        expect(source.destroyed).toBe(true);
      },
    );

    it('should send a 205 response with no body or Content-Type, and a zero Content-Length, for a StreamableFile', async () => {
      const source = Readable.from(['abcd']);

      const res = await replyWith(
        new StreamableFile(source, { type: 'text/csv', length: 4 }),
        205,
      );

      expect(res.status).toBe(205);
      expect(res.headers['content-type']).toBeUndefined();
      expect(res.headers['content-length']).toBe('0');
      expect(res.body).toHaveLength(0);
      expect(source.destroyed).toBe(true);
    });

    // Middleware written for Express wraps them to log or reshape the body,
    // and the Express adapter replies through them
    describe('when a middleware wrapped res.send() and res.json()', () => {
      const wrap = (calls: string[]) => (res: NodeResponse) => {
        const { send, json } = res;
        res.send = function (this: NodeResponse, body?: unknown) {
          calls.push(`send ${typeof body === 'string' ? body : typeof body}`);
          return send.call(this, body);
        };
        res.json = function (this: NodeResponse, body: unknown) {
          calls.push(`json ${JSON.stringify(body)}`);
          return json.call(this, body);
        };
      };

      it.each([
        {
          kind: 'an object',
          body: { a: 1 },
          calls: ['json {"a":1}', 'send {"a":1}'],
          type: 'application/json; charset=utf-8',
          text: '{"a":1}',
        },
        {
          kind: 'a string',
          body: 'Nest',
          calls: ['send Nest'],
          type: 'text/plain; charset=utf-8',
          text: 'Nest',
        },
        {
          kind: 'a number',
          body: 42,
          calls: ['send 42'],
          type: 'text/plain; charset=utf-8',
          text: '42',
        },
      ])(
        'should send $kind through them',
        async ({ body, calls, type, text }) => {
          const seen: string[] = [];

          const res = await replyWith(body, undefined, wrap(seen));

          expect(seen).toEqual(calls);
          expect(res.headers['content-type']).toBe(type);
          expect(res.text).toBe(text);
        },
      );

      it('should send the body they reshaped, with its length', async () => {
        const res = await replyWith({ a: 'ż' }, 201, response => {
          const json = response.json;
          response.json = function (this: NodeResponse, body: unknown) {
            return json.call(this, { data: body });
          };
        });

        expect(res.status).toBe(201);
        expect(res.headers['content-length']).toBe(
          String(Buffer.byteLength('{"data":{"a":"ż"}}')),
        );
        expect(res.text).toBe('{"data":{"a":"ż"}}');
      });

      it.each([200, 204])(
        'should hand them an empty reply with a %i, as Express does',
        async statusCode => {
          const seen: string[] = [];

          const res = await replyWith(undefined, statusCode, wrap(seen));

          expect(seen).toEqual(['send undefined']);
          expect(res.status).toBe(statusCode);
          expect(res.text).toBe('');
        },
      );

      it('should hand them the 400 a failed StreamableFile answers with', async () => {
        const seen: string[] = [];
        const source = new Readable({
          read() {
            this.destroy(new Error('read failed'));
          },
        });

        const res = await replyWith(
          new StreamableFile(source, { length: 100 }).setErrorLogger(() => {}),
          undefined,
          wrap(seen),
        );

        expect(seen).toEqual(['send Bad Request']);
        expect(res.status).toBe(400);
        expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
        expect(res.headers['content-length']).toBe(
          String('Bad Request'.length),
        );
        expect(res.text).toBe('Bad Request');
      });
    });

    describe('when the body is a StreamableFile', () => {
      it('should pipe the stream, with the headers given by its options', async () => {
        const file = new StreamableFile(Readable.from(['a,b\n', '1,2\n']), {
          type: 'text/csv',
          disposition: 'attachment; filename="data.csv"',
          length: 8,
        });

        const res = await replyWith(file);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('text/csv');
        expect(res.headers['content-disposition']).toBe(
          'attachment; filename="data.csv"',
        );
        expect(res.headers['content-length']).toBe('8');
        expect(res.text).toBe('a,b\n1,2\n');
      });

      it('should send a buffer as an octet stream of its length by default', async () => {
        const buffer = Buffer.from('zażółć');

        const res = await replyWith(new StreamableFile(buffer));

        expect(res.headers['content-type']).toBe('application/octet-stream');
        expect(res.headers['content-length']).toBe(String(buffer.length));
        expect(res.body).toEqual(buffer);
      });

      it('should keep the headers set by the handler', async () => {
        const file = new StreamableFile(Buffer.from('hello'), {
          type: 'application/pdf',
          disposition: 'inline',
        });

        const res = await replyWith(file, undefined, response => {
          response.setHeader('Content-Type', 'text/plain');
          response.setHeader('Content-Disposition', 'attachment');
        });

        expect(res.headers['content-type']).toBe('text/plain');
        expect(res.headers['content-disposition']).toBe('attachment');
        expect(res.text).toBe('hello');
      });

      it('should hand a stream error to the error handler of the StreamableFile', async () => {
        const error = new Error('read failed');
        const errorHandler = vi.fn(
          (err: Error, response: StreamableHandlerResponse) => {
            response.statusCode = 503;
            response.send(`custom: ${err.message}`);
          },
        );
        const source = new Readable({
          read() {
            this.destroy(error);
          },
        });

        const res = await replyWith(
          new StreamableFile(source).setErrorHandler(errorHandler),
        );

        expect(errorHandler).toHaveBeenCalledExactlyOnceWith(
          error,
          expect.anything(),
        );
        expect(res.status).toBe(503);
        expect(res.text).toBe('custom: read failed');
      });

      it('should answer a stream error with a 400 by default, and log the error', async () => {
        const error = new Error('read failed');
        const errorLogger = vi.fn();
        const source = new Readable({
          read() {
            this.destroy(error);
          },
        });

        const res = await replyWith(
          new StreamableFile(source).setErrorLogger(errorLogger),
        );

        expect(res.status).toBe(400);
        expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
        // The message may name the path the stream reads from
        expect(res.text).toBe('Bad Request');
        expect(errorLogger).toHaveBeenCalledWith(error);
      });

      it('should send the length of the error response, not of the file', async () => {
        const source = new Readable({
          read() {
            this.destroy(new Error('read failed'));
          },
        });

        const res = await replyWith(
          new StreamableFile(source, { length: 100 }).setErrorLogger(() => {}),
        );

        expect(res.status).toBe(400);
        expect(res.headers['content-length']).toBe(
          String('Bad Request'.length),
        );
        expect(res.text).toBe('Bad Request');
      });

      it('should send an object of the error handler as JSON', async () => {
        const source = new Readable({
          read() {
            this.destroy(new Error('ENOENT'));
          },
        });

        const res = await replyWith(
          new StreamableFile(source, {
            type: 'application/pdf',
          }).setErrorHandler((_err, response) => {
            response.statusCode = 404;
            response.send({ message: 'missing' } as any);
          }),
        );

        expect(res.status).toBe(404);
        expect(res.headers['content-type']).toBe(
          'application/json; charset=utf-8',
        );
        expect(res.text).toBe('{"message":"missing"}');
      });

      it('should answer a stream error without the headers of the file', async () => {
        const source = new Readable({
          read() {
            this.destroy(new Error('ENOENT'));
          },
        });

        const res = await replyWith(
          new StreamableFile(source, {
            disposition: 'attachment; filename="report.csv"',
          }).setErrorLogger(() => {}),
          undefined,
          response => {
            response.setHeader('Content-Encoding', 'gzip');
            response.setHeader('Content-Language', 'de');
            response.setHeader('Content-Range', 'bytes 0-9/100');
          },
        );

        expect(res.status).toBe(400);
        expect(res.headers['content-disposition']).toBeUndefined();
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.headers['content-language']).toBeUndefined();
        expect(res.headers['content-range']).toBeUndefined();
        expect(res.text).toBe('Bad Request');
      });

      it.each(['image/', 'pdf', 'image/png'])(
        'should answer a source that fails with a plain-text 400 (type "%s")',
        async type => {
          // e.g. a type built from a file name without an extension, and a
          // file that does not exist
          const source = new Readable({
            read() {
              this.destroy(new Error('ENOENT'));
            },
          });

          const res = await replyWith(
            new StreamableFile(source, { type }).setErrorLogger(() => {}),
          );

          expect(res.status).toBe(400);
          expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
          expect(res.text).toBe('Bad Request');
        },
      );

      it('should log what the error handler throws, and destroy the response', async () => {
        const logger = vi
          .spyOn((adapter as any).logger, 'error')
          .mockImplementation(() => {});
        const handlerError = new TypeError('invalid media type');
        const source = new Readable({
          read() {
            this.destroy(new Error('ENOENT'));
          },
        });
        const file = new StreamableFile(source).setErrorHandler(() => {
          throw handlerError;
        });

        await expect(replyWith(file)).rejects.toThrow('socket hang up');
        expect(logger).toHaveBeenCalledWith(handlerError);
      });

      it('should destroy the response when an async error handler rejects', async () => {
        const logger = vi
          .spyOn((adapter as any).logger, 'error')
          .mockImplementation(() => {});
        const handlerError = new Error('Audit failed');
        const source = new Readable({
          read() {
            this.destroy(new Error('ENOENT'));
          },
        });
        const file = new StreamableFile(source).setErrorHandler(async () => {
          await Promise.resolve();
          throw handlerError;
        });

        await expect(replyWith(file)).rejects.toThrow('socket hang up');
        expect(logger).toHaveBeenCalledWith(handlerError);
      });

      it.each([
        ['fails', new Error('EIO: i/o error, read')],
        ['closes early', undefined],
      ] as const)('aborts if the source %s mid-file', async (_, error) => {
        let reads = 0;
        const source = new Readable({
          read() {
            if (reads++ === 0) {
              this.push('first chunk');
            } else {
              this.destroy(error);
            }
          },
        });
        adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
          adapter.reply(
            res,
            new StreamableFile(source).setErrorLogger(() => {}),
          ),
        );

        // A truncated file must not look complete to the client
        const complete = await new Promise<boolean>(resolve => {
          http
            .get({ host: '127.0.0.1', port, path: '/' }, res => {
              res.resume();
              res.on('close', () => resolve(res.complete));
            })
            .on('error', () => resolve(false));
        });

        expect(complete).toBe(false);
      });

      it('should not report a source without "readableEnded" that closes after its end', async () => {
        // e.g. a streamx stream, such as the archives of tar-stream. The file is
        // too large for the socket to take before the source closes.
        const content = Buffer.alloc(8 * 1024 * 1024, 'a');
        const source = new Readable({ read() {} });
        source.push(content);
        source.push(null);
        Object.defineProperty(source, 'readableEnded', { value: undefined });
        const errorLogger = vi.fn();

        const res = await replyWith(
          new StreamableFile(source).setErrorLogger(errorLogger),
        );

        expect(res.status).toBe(200);
        expect(content.equals(res.body)).toBe(true);
        expect(errorLogger).not.toHaveBeenCalled();
      });

      it('should hand a source that failed before the reply to the error handler', async () => {
        // e.g. ENOENT from fs.createReadStream() while an interceptor awaits
        const source = new PassThrough();
        const error = new Error('ENOENT');
        const errorHandler = vi.fn(
          (err: Error, response: StreamableHandlerResponse) => {
            response.statusCode = 410;
            response.send('gone');
          },
        );
        const file = new StreamableFile(source).setErrorHandler(errorHandler);
        source.destroy(error);
        await new Promise(resolve => setImmediate(resolve));

        const res = await replyWith(file);

        expect(errorHandler).toHaveBeenCalledExactlyOnceWith(
          error,
          expect.anything(),
        );
        expect(res.status).toBe(410);
        expect(res.text).toBe('gone');
      });

      it.each(['GET', 'HEAD'])(
        'should hand a source destroyed before the reply without an error to the error handler (%s)',
        async method => {
          // e.g. a file stream closed while an interceptor awaits, which
          // emits no 'error', nor anything else that would end the response
          const source = new PassThrough();
          const errorHandler = vi.fn(
            (err: Error, response: StreamableHandlerResponse) => {
              response.statusCode = 410;
              response.send('gone');
            },
          );
          const file = new StreamableFile(source).setErrorHandler(errorHandler);
          source.destroy();
          await new Promise(resolve => setImmediate(resolve));

          const res = await replyWith(file, undefined, undefined, { method });

          expect(errorHandler).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ code: 'ERR_STREAM_PREMATURE_CLOSE' }),
            expect.anything(),
          );
          expect(res.status).toBe(410);
        },
      );

      it('should end a HEAD response without reading the whole source', async () => {
        const chunkCount = 1000;
        const chunk = Buffer.alloc(1024);
        let reads = 0;
        const source = new Readable({
          read() {
            this.push(++reads > chunkCount ? null : chunk);
          },
        });

        const res = await replyWith(
          new StreamableFile(source),
          undefined,
          undefined,
          { method: 'HEAD' },
        );

        expect(res.status).toBe(200);
        await vi.waitFor(() => expect(source.destroyed).toBe(true));
        expect(reads).toBeLessThan(chunkCount);
      });

      it('should end a HEAD response when the source has no data', async () => {
        const file = new StreamableFile(Buffer.alloc(0));
        await new Promise(resolve => setImmediate(resolve));

        const res = await replyWith(file, undefined, undefined, {
          method: 'HEAD',
        });

        expect(res.status).toBe(200);
      });

      it('should end a HEAD response when the source has already ended', async () => {
        const source = new Readable({ read() {} });
        source.push(null);
        source.resume();
        await new Promise(resolve => source.once('end', resolve));

        const res = await replyWith(
          new StreamableFile(source),
          undefined,
          undefined,
          { method: 'HEAD' },
        );

        expect(res.status).toBe(200);
      });

      it('should leave an error opening the source of a HEAD response to the error handler', async () => {
        const source = new Readable({
          read() {
            this.destroy(new Error('ENOENT'));
          },
        });

        const res = await replyWith(
          new StreamableFile(source).setErrorLogger(() => {}),
          undefined,
          undefined,
          { method: 'HEAD' },
        );

        expect(res.status).toBe(400);
      });

      it('should destroy the source stream when the client disconnects early', async () => {
        const source = new PassThrough();
        const errorHandler = vi.fn();
        let replied!: () => void;
        const handled = new Promise<void>(resolve => (replied = resolve));
        adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
          adapter.reply(
            res,
            new StreamableFile(source)
              .setErrorHandler(errorHandler)
              .setErrorLogger(() => {}),
          );
          replied();
        });
        const clientRequest = http.request({
          host: '127.0.0.1',
          port,
          path: '/',
          agent: false,
        });
        clientRequest.on('error', () => {});
        clientRequest.end();

        await handled;
        source.write('partial');
        const [response] = await once(clientRequest, 'response');
        await once(response, 'data');
        clientRequest.destroy();

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
        expect(source.readableEnded).toBe(false);
        expect(errorHandler).not.toHaveBeenCalled();
      });

      it('should destroy the source streams of pipelined responses when the connection closes', async () => {
        // Responses queued behind an unread one on the same connection: they
        // have no socket of their own, and may never be closed themselves
        const connection = Object.assign(new EventEmitter(), {
          destroyed: false,
        });
        const sources = Array.from({ length: 3 }, () => new PassThrough());
        for (const source of sources) {
          const response = Object.assign(new PassThrough(), {
            getHeader: vi.fn(),
            setHeader: vi.fn(),
            hasHeader: vi.fn(() => false),
            req: { method: 'GET', socket: connection },
          });
          adapter.reply(response as any, new StreamableFile(source));
          source.write('partial');
        }
        expect(connection.listenerCount('close')).toBe(1);

        connection.emit('close');

        await vi.waitFor(() =>
          expect(sources.every(source => source.destroyed)).toBe(true),
        );
      });

      it('should destroy the source stream when the client disconnected before the reply', async () => {
        const source = new PassThrough();
        const errorHandler = vi.fn();
        let replied!: () => void;
        const handled = new Promise<void>(resolve => (replied = resolve));
        const clientRequest = http.request({
          host: '127.0.0.1',
          port,
          path: '/',
          agent: false,
        });
        adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
          clientRequest.destroy();
          // "close" has already fired when reply() runs
          await once(res, 'close');
          adapter.reply(
            res,
            new StreamableFile(source)
              .setErrorHandler(errorHandler)
              .setErrorLogger(() => {}),
          );
          replied();
        });
        clientRequest.on('error', () => {});
        clientRequest.end();

        await handled;

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
        expect(errorHandler).not.toHaveBeenCalled();
      });

      it('should not destroy a source that has ended', async () => {
        const source = new PassThrough({ autoDestroy: false });
        let closed!: Promise<unknown>;
        adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
          closed = once(res, 'close');
          adapter.reply(res, new StreamableFile(source));
          source.end('done');
        });

        const res = await request(port);
        await closed;
        await new Promise(resolve => setImmediate(resolve));

        expect(res.text).toBe('done');
        expect(source.readableEnded).toBe(true);
        expect(source.destroyed).toBe(false);
      });

      describe('when the source is in object mode', () => {
        const createStreamResponse = () =>
          Object.assign(new PassThrough(), {
            getHeader: vi.fn(),
            setHeader: vi.fn(),
            hasHeader: vi.fn(() => false),
          });

        it('should send the strings and bytes it emits', async () => {
          const source = Readable.from([
            'first ',
            Buffer.from('second '),
            new Uint8Array([116, 104, 105, 114, 100]),
          ]);

          const res = await replyWith(new StreamableFile(source));

          expect(res.status).toBe(200);
          expect(res.text).toBe('first second third');
        });

        it('should write an empty first chunk, which sends the headers early', async () => {
          let write!: ReturnType<typeof vi.spyOn>;

          const res = await replyWith(
            new StreamableFile(Readable.from(['', 'later'])),
            undefined,
            response => {
              write = vi.spyOn(response, 'write');
            },
          );

          expect(res.text).toBe('later');
          expect(write.mock.calls.map(([chunk]) => chunk)).toEqual([
            '',
            'later',
          ]);
        });

        it.each([
          ['an object', { id: 1 }],
          ['an array', ['a', 'b']],
          ['a number', 42],
        ])(
          'should fail the stream on %s without writing it',
          async (_, chunk) => {
            const errorHandler = vi.fn();
            const response = createStreamResponse();
            const write = vi.spyOn(response, 'write');
            response.resume();
            // The chunk first, last (the source may have ended before it
            // is written) and in between
            const sources = [
              Readable.from([chunk]),
              Readable.from(['first', chunk]),
              Readable.from(['first', chunk, 'last']),
            ];

            for (const source of sources) {
              const file = new StreamableFile(source).setErrorHandler(
                errorHandler,
              );
              adapter.reply(response as any, file);
            }

            await vi.waitFor(() =>
              expect(errorHandler).toHaveBeenCalledTimes(sources.length),
            );
            expect(errorHandler).toHaveBeenCalledWith(
              expect.objectContaining({
                name: 'TypeError',
                message: expect.stringContaining(
                  'A StreamableFile can only send string and Uint8Array chunks',
                ),
              }),
              expect.anything(),
            );
            expect(write).not.toHaveBeenCalledWith(chunk, expect.anything());
            expect(write).not.toHaveBeenCalledWith(chunk);
            for (const source of sources) {
              expect(source.destroyed).toBe(true);
              expect(source.readableEnded).toBe(false);
            }
          },
        );

        it('should answer 400 for such a chunk before any data', async () => {
          const file = new StreamableFile(
            Readable.from([{ id: 1 }]),
          ).setErrorLogger(() => {});

          const res = await replyWith(file);

          expect(res.status).toBe(400);
          expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
          expect(res.text).toBe('Bad Request');
        });

        it('should abort the response for such a chunk after some data', async () => {
          adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
            adapter.reply(
              res,
              new StreamableFile(
                Readable.from(['first', ['a', 'b']]),
              ).setErrorLogger(() => {}),
            ),
          );

          // A truncated body must not look complete to the client
          const complete = await new Promise<boolean>(resolve => {
            http
              .get({ host: '127.0.0.1', port, path: '/' }, res => {
                res.resume();
                res.on('close', () => resolve(res.complete));
              })
              .on('error', () => resolve(false));
          });

          expect(complete).toBe(false);
        });

        it('should end the response for a source that has already ended', async () => {
          const source = Readable.from([]);
          source.resume();
          await new Promise(resolve => source.once('end', resolve));

          const res = await replyWith(new StreamableFile(source));

          expect(res.status).toBe(200);
          expect(res.text).toBe('');
        });
      });
    });

    // Node only sends a "Trailer" header with a chunked body
    describe('on a route that declares trailers', () => {
      const serve = async (answer: (res: NodeResponse) => unknown) => {
        adapter.get('/', (_req: NodeRequest, res: NodeResponse) => {
          res.setHeader('Trailer', 'Content-MD5');
          answer(res);
        });
        return port;
      };
      const file = () => new StreamableFile(Buffer.from('data'));
      const chunkedFile = () =>
        new StreamableFile(Readable.from([Buffer.from('data')]));

      it.each<[string, (res: NodeResponse) => unknown, number, string]>([
        [
          'an error body',
          res => adapter.reply(res, { message: 'Bad' }, 400),
          400,
          '{"message":"Bad"}',
        ],
        ['text', res => adapter.reply(res, 'text'), 200, 'text'],
        [
          'a file of known length',
          res => adapter.reply(res, file()),
          200,
          'data',
        ],
        ['a file with a 204', res => adapter.reply(res, file(), 204), 204, ''],
        ['res.send()', res => res.send('text'), 200, 'text'],
        [
          'res.redirect()',
          res => res.redirect('/x'),
          302,
          'Found. Redirecting to /x',
        ],
      ])(
        'should send %s without the header',
        async (_, answer, status, text) => {
          const res = await request(await serve(answer));

          expect(res.status).toBe(status);
          expect(res.text).toBe(text);
          expect(res.headers.trailer).toBeUndefined();
        },
      );

      it('should answer a file that failed before the reply', async () => {
        const source = new PassThrough();
        const failed = new StreamableFile(source).setErrorLogger(() => {});
        source.destroy(new Error('ENOENT'));
        await new Promise(resolve => source.once('close', resolve));

        const res = await request(
          await serve(res => adapter.reply(res, failed)),
        );

        expect(res.status).toBe(400);
        expect(res.headers.trailer).toBeUndefined();
      });

      it.each([
        ['a file', file, '4'],
        ['a file of unknown length', chunkedFile, undefined],
      ])('should answer HEAD for %s', async (_, body, length) => {
        const port = await serve(res => adapter.reply(res, body()));

        const res = await request(port, { method: 'HEAD' });

        expect(res.status).toBe(200);
        expect(res.headers.trailer).toBeUndefined();
        expect(res.headers['content-length']).toBe(length);
      });

      it('should answer HEAD for res.send() with a stream', async () => {
        const port = await serve(res =>
          res.send(Readable.from([Buffer.from('data')])),
        );

        const get = await request(port);
        const head = await request(port, { method: 'HEAD' });

        expect(get.text).toBe('data');
        expect(get.headers.trailer).toBe('Content-MD5');
        expect(head.status).toBe(200);
        expect(head.headers.trailer).toBeUndefined();
      });

      it('should send res.sendFile() without the header', async () => {
        // Keep the checkout path out of send's dotfile check.
        const root = import.meta.dirname;
        const name = 'node-adapter.spec.ts';
        const port = await serve(res => res.sendFile(name, { root }));

        const res = await request(port);

        expect(res.status).toBe(200);
        expect(res.body.equals(readFileSync(join(root, name)))).toBe(true);
        expect(res.headers.trailer).toBeUndefined();
      });

      it('should answer an injected request without the header', async () => {
        await serve(res => adapter.reply(res, file()));

        const res = await adapter.inject({ method: 'GET', url: '/' });

        expect(res.statusCode).toBe(200);
        expect(res.payload).toBe('data');
      });

      it('should keep the header and the trailers of a chunked file', async () => {
        const port = await serve(res => {
          const source = Readable.from([Buffer.from('data')]);
          source.once('end', () => res.addTrailers({ 'Content-MD5': 'abc' }));
          adapter.reply(res, new StreamableFile(source));
        });

        const res = await new Promise<http.IncomingMessage>(
          (resolve, reject) => {
            http
              .get({ host: '127.0.0.1', port, agent: false }, res => {
                res.resume();
                res.once('end', () => resolve(res));
              })
              .on('error', reject);
          },
        );

        expect(res.headers.trailer).toBe('Content-MD5');
        expect(res.trailers).toEqual({ 'content-md5': 'abc' });
      });

      it('should send a file to an HTTP/1.0 client without the header', async () => {
        const port = await serve(res => adapter.reply(res, chunkedFile()));

        const raw = await new Promise<string>((resolve, reject) => {
          let data = '';
          net
            .connect(port, '127.0.0.1', function (this: net.Socket) {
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
    });

    it('should pass an error ending a HEAD response to the error handler', async () => {
      const endError = new Error('Invalid status message');
      const errorHandler = vi.fn((_err: Error, res: any) => res.destroy());
      adapter.get('/', (_req: NodeRequest, res: NodeResponse) => {
        vi.spyOn(res, 'end').mockImplementation(() => {
          throw endError;
        });
        adapter.reply(
          res,
          new StreamableFile(Buffer.from('data')).setErrorHandler(errorHandler),
        );
      });

      await expect(request(port, { method: 'HEAD' })).rejects.toThrow();
      expect(errorHandler).toHaveBeenCalledWith(endError, expect.anything());
    });
  });

  describe('status', () => {
    it('should set the status code and return the response', async () => {
      const port = await startServer();
      adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
        const returned = adapter.status(res, 418);
        res.end(String(returned === res));
      });

      const res = await request(port);

      expect(res.status).toBe(418);
      expect(res.text).toBe('true');
    });
  });

  describe('redirect', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    const redirectTo = (statusCode: number, url: string) => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.redirect(res, statusCode, url),
      );
      return request(port);
    };

    it.each([
      [301, 'Moved Permanently'],
      [302, 'Found'],
      [307, 'Temporary Redirect'],
    ])(
      'should send a %i with the Location header and the note Express sends',
      async (statusCode, message) => {
        const res = await redirectTo(statusCode, '/login?next=%2Fhome');

        expect(res.status).toBe(statusCode);
        expect(res.headers.location).toBe('/login?next=%2Fhome');
        expect(res.headers.vary).toBe('Accept');
        expect(res.text).toBe(`${message}. Redirecting to /login?next=%2Fhome`);
      },
    );

    it('should percent-encode the Location without encoding it twice', async () => {
      const res = await redirectTo(302, '/a b/zażółć?q=ä&done=100%25');

      expect(res.headers.location).toBe(
        '/a%20b/za%C5%BC%C3%B3%C5%82%C4%87?q=%C3%A4&done=100%25',
      );
    });

    it('should encode CR and LF, so a URL cannot inject response headers', async () => {
      const res = await redirectTo(
        302,
        'https://example.com/\r\nSet-Cookie: session=stolen',
      );

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(
        'https://example.com/%0D%0ASet-Cookie:%20session=stolen',
      );
      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('setHeader / getHeader / appendHeader', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    const run = async (handler: (res: NodeResponse) => unknown) => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, { got: handler(res) ?? null }),
      );
      const res = await request(port);
      return { res, got: JSON.parse(res.text).got };
    };

    it('should set a header, and read it back case-insensitively', async () => {
      const { res, got } = await run(response => {
        adapter.setHeader(response, 'X-Custom', 'one');
        return adapter.getHeader(response, 'x-custom');
      });

      expect(got).toBe('one');
      expect(res.headers['x-custom']).toBe('one');
    });

    it('should replace a header that was set before', async () => {
      const { res } = await run(response => {
        adapter.setHeader(response, 'x-custom', 'one');
        adapter.setHeader(response, 'x-custom', 'two');
      });

      expect(res.headers['x-custom']).toBe('two');
    });

    it('should add the charset to a Content-Type, as the ExpressAdapter does', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
        adapter.setHeader(res, 'Content-Type', 'text/html');
        adapter.reply(res, '<p>zażółć</p>');
      });

      const res = await request(port);

      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.text).toBe('<p>zażółć</p>');
    });

    it('should keep a Content-Type that has a charset already', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
        adapter.setHeader(res, 'Content-Type', 'text/html; charset=latin1');
        adapter.reply(res, '<p>abc</p>');
      });

      const res = await request(port);

      expect(res.headers['content-type']).toBe('text/html; charset=latin1');
    });

    it('should append to an existing header instead of overwriting it', async () => {
      const { got } = await run(response => {
        adapter.appendHeader(response, 'x-a', '1');
        adapter.appendHeader(response, 'x-a', '2');
        adapter.appendHeader(response, 'x-a', '3');
        return adapter.getHeader(response, 'x-a');
      });

      expect(got).toEqual(['1', '2', '3']);
    });

    it('should append after setHeader, whatever the case of the name', async () => {
      const { got } = await run(response => {
        adapter.setHeader(response, 'X-A', '1');
        adapter.appendHeader(response, 'x-a', '2');
        return adapter.getHeader(response, 'X-A');
      });

      expect(got).toEqual(['1', '2']);
    });

    it('should not change the array a header was set to', async () => {
      const defaults = ['theme=dark'];

      const { got } = await run(response => {
        response.setHeader('Set-Cookie', defaults);
        adapter.appendHeader(response, 'Set-Cookie', 'session=1');
        return adapter.getHeader(response, 'Set-Cookie');
      });

      expect(got).toEqual(['theme=dark', 'session=1']);
      expect(defaults).toEqual(['theme=dark']);
    });

    it('should send every appended Set-Cookie value', async () => {
      const { res } = await run(response => {
        adapter.appendHeader(response, 'Set-Cookie', 'a=1');
        adapter.appendHeader(response, 'Set-Cookie', 'b=2');
      });

      expect(res.headers['set-cookie']).toEqual(['a=1', 'b=2']);
    });
  });

  describe('isHeadersSent', () => {
    it('should tell whether the headers have been sent', async () => {
      const port = await startServer();
      const states: boolean[] = [];
      adapter.get('/', (req: NodeRequest, res: NodeResponse) => {
        states.push(adapter.isHeadersSent(res));
        res.writeHead(200);
        states.push(adapter.isHeadersSent(res));
        res.end();
      });

      await request(port);

      expect(states).toEqual([false, true]);
    });
  });

  describe('getRequestHostname / getRequestMethod / getRequestUrl', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    it('should return the host name without the port', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, adapter.getRequestHostname(req)),
      );

      const res = await request(port, {
        headers: { host: 'api.example.test:8080' },
      });

      expect(res.text).toBe('api.example.test');
    });

    it('should return the request method', async () => {
      adapter.all('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, adapter.getRequestMethod(req)),
      );

      expect((await request(port, { method: 'PATCH' })).text).toBe('PATCH');
      expect((await request(port, { method: 'GET' })).text).toBe('GET');
    });

    it('should return the original URL with its query string, also in a mounted middleware', async () => {
      adapter.use('/api', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, { url: adapter.getRequestUrl(req), raw: req.url }),
      );

      const res = await request(port, { path: '/api/users?page=2' });

      expect(JSON.parse(res.text)).toEqual({
        url: '/api/users?page=2',
        raw: '/users?page=2',
      });
    });
  });

  describe('end', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    it('should end the response with the given message', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.end(res, 'bye'),
      );

      const res = await request(port);

      expect(res.status).toBe(200);
      expect(res.text).toBe('bye');
    });

    it('should end the response without a body', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.end(res),
      );

      const res = await request(port);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(0);
    });
  });

  describe('render / setViewEngine / setBaseViewsDir', () => {
    let viewsDir: string;
    const fakeEngine = {
      __express: (
        file: string,
        data: Record<string, any>,
        callback: (err: unknown, html?: string) => void,
      ) =>
        callback(
          null,
          readFileSync(file, 'utf8').replace('{{name}}', data.name),
        ),
    };

    beforeAll(() => {
      viewsDir = mkdtempSync(join(tmpdir(), 'nest-node-adapter-views-'));
      writeFileSync(join(viewsDir, 'index.fake'), '<h1>Hello {{name}}</h1>');
    });

    afterAll(() => rmSync(viewsDir, { recursive: true, force: true }));

    const renderIndex = async () => {
      const port = await startServer();
      adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
        await adapter.render(res, 'index', { name: 'Zażółć' });
      });
      return request(port);
    };

    it('should render the view with the configured engine, as HTML', async () => {
      adapter.setViewEngine({ engine: { fake: fakeEngine }, root: viewsDir });

      const res = await renderIndex();

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.text).toBe('<h1>Hello Zażółć</h1>');
      expect(res.headers['content-length']).toBe(
        String(Buffer.byteLength('<h1>Hello Zażółć</h1>')),
      );
    });

    it('should add the charset to a Content-Type set natively before rendering', async () => {
      adapter.setViewEngine({ engine: { fake: fakeEngine }, root: viewsDir });
      adapter.use((req: NodeRequest, res: NodeResponse, next: Next) => {
        res.setHeader('Content-Type', 'text/html');
        next();
      });

      const res = await renderIndex();

      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.text).toBe('<h1>Hello Zażółć</h1>');
    });

    it('should look views up in the directory set with setBaseViewsDir()', async () => {
      const returned = adapter
        .setViewEngine({ engine: { fake: fakeEngine } })
        .setBaseViewsDir(viewsDir);

      const res = await renderIndex();

      expect(returned).toBe(adapter);
      expect(res.text).toBe('<h1>Hello Zażółć</h1>');
    });

    it('should pass res.locals to the view, under the data the handler returns', async () => {
      const seen: Record<string, any>[] = [];
      adapter.setViewEngine({
        engine: {
          fake: {
            __express: (
              file: string,
              data: Record<string, any>,
              callback: (err: unknown, html?: string) => void,
            ) => {
              seen.push(data);
              callback(null, 'ok');
            },
          },
        },
        root: viewsDir,
        defaultContext: { site: 'default', user: 'default', name: 'default' },
      });
      const port = await startServer();
      adapter.use((req: NodeRequest, res: NodeResponse, next: Next) => {
        res.locals.user = 'from locals';
        res.locals.name = 'from locals';
        next();
      });
      adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
        await adapter.render(res, 'index', { name: 'from handler' });
      });

      await request(port);

      // As with Express' res.render()
      expect(seen[0]).toMatchObject({
        site: 'default',
        user: 'from locals',
        name: 'from handler',
      });
    });

    it('should send the HTML through a res.send() a middleware wrapped, as Express does', async () => {
      adapter.setViewEngine({ engine: { fake: fakeEngine }, root: viewsDir });
      const sent: unknown[] = [];
      const port = await startServer();
      adapter.use((req: NodeRequest, res: NodeResponse, next: Next) => {
        const send = res.send;
        res.send = function (this: NodeResponse, body?: unknown) {
          sent.push(body);
          return send.call(this, body);
        };
        next();
      });
      adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
        await adapter.render(res, 'index', { name: 'Zażółć' });
      });

      const res = await request(port);

      expect(sent).toEqual(['<h1>Hello Zażółć</h1>']);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.text).toBe('<h1>Hello Zażółć</h1>');
    });

    it('should pass the values of setLocal() to every view, under res.locals and the handler data', async () => {
      const seen: Record<string, any>[] = [];
      // Before the engine is set, as with Express' app.locals
      const returned = adapter.setLocal('site', 'local').setLocal('user', 'x');
      adapter.setViewEngine({
        engine: {
          fake: {
            __express: (
              file: string,
              data: Record<string, any>,
              callback: (err: unknown, html?: string) => void,
            ) => {
              seen.push(data);
              callback(null, 'ok');
            },
          },
        },
        root: viewsDir,
        defaultContext: { site: 'default', theme: 'default' },
      });
      const port = await startServer();
      adapter.use((req: NodeRequest, res: NodeResponse, next: Next) => {
        res.locals.user = 'from locals';
        next();
      });
      adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
        await adapter.render(res, 'index', { name: 'from handler' });
      });

      await request(port);

      expect(returned).toBe(adapter);
      expect(seen[0]).toMatchObject({
        theme: 'default',
        site: 'local',
        user: 'from locals',
        name: 'from handler',
      });
    });

    it('should reject when no view engine is configured', async () => {
      await expect(
        adapter.render({} as NodeResponse, 'index', {}),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
    });
  });

  describe('setErrorHandler', () => {
    it.each([undefined, '', 'api', '/api/'])(
      'should handle the errors of routes inside and outside of the prefix %j',
      async prefix => {
        const port = await startServer();
        adapter.get('/api/fail', () => {
          throw new Error('inside');
        });
        adapter.get('/fail', () => {
          throw new Error('outside');
        });
        adapter.setErrorHandler(
          (err: Error, req: NodeRequest, res: NodeResponse, next: Next) =>
            adapter.reply(res, `handled: ${err.message}`, 500),
          prefix,
        );

        expect((await request(port, { path: '/api/fail' })).text).toBe(
          'handled: inside',
        );
        expect((await request(port, { path: '/fail' })).text).toBe(
          'handled: outside',
        );
      },
    );
  });

  describe('setNotFoundHandler', () => {
    let port: number;
    let handledBy: string[];

    beforeEach(async () => {
      port = await startServer();
      handledBy = [];
    });

    const notFoundHandler =
      (name: string) => (req: NodeRequest, res: NodeResponse) => {
        handledBy.push(`${name} ${req.method} ${adapter.getRequestUrl(req)}`);
        adapter.reply(res, { handledBy: name }, 404);
      };

    const routeTo = (path: string) =>
      adapter.get(path, (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, `route ${path}`),
      );

    it.each([undefined, '', '/'])(
      'should handle every unmatched request for prefix %j',
      async prefix => {
        routeTo('/hello');
        adapter.setNotFoundHandler(notFoundHandler('root'), prefix);

        expect((await request(port, { path: '/hello' })).text).toBe(
          'route /hello',
        );
        const res = await request(port, { path: '/missing?x=1' });

        expect(res.status).toBe(404);
        expect(JSON.parse(res.text)).toEqual({ handledBy: 'root' });
        await request(port, { method: 'POST', path: '/' });
        expect(handledBy).toEqual(['root GET /missing?x=1', 'root POST /']);
      },
    );

    it.each(['api', '/api', 'api/', '/api/'])(
      'should handle only the unmatched requests under the prefix %s',
      async prefix => {
        routeTo('/api/hello');
        adapter.setNotFoundHandler(notFoundHandler('api'), prefix);

        expect((await request(port, { path: '/api/hello' })).text).toBe(
          'route /api/hello',
        );
        for (const path of ['/api', '/api/', '/api/missing']) {
          expect((await request(port, { path })).status).toBe(404);
        }
        // Not under the prefix: left to the default handler
        for (const path of ['/missing', '/apiary']) {
          expect((await request(port, { path })).status).toBe(404);
        }
        expect(handledBy).toEqual([
          'api GET /api',
          'api GET /api/',
          'api GET /api/missing',
        ]);
      },
    );

    it('should handle method misses on the excluded routes, whatever method the exclusion names', async () => {
      // Excluded routes live at the root, out of the prefix mount's reach
      routeTo('/hello');
      routeTo('/health/live');
      adapter.setNotFoundHandler(notFoundHandler('api'), 'api', [
        { path: 'hello', method: RequestMethod.GET },
        { path: '/health/{*path}', method: RequestMethod.ALL },
      ]);

      expect((await request(port, { path: '/hello' })).text).toBe(
        'route /hello',
      );
      expect((await request(port, { path: '/health/live' })).text).toBe(
        'route /health/live',
      );
      expect(
        (await request(port, { method: 'POST', path: '/hello' })).status,
      ).toBe(404);
      expect(
        (await request(port, { method: 'DELETE', path: '/health/live' }))
          .status,
      ).toBe(404);
      expect(handledBy).toEqual(['api POST /hello', 'api DELETE /health/live']);
    });

    it('should leave the requests under the prefix of another application sharing the adapter to that application', async () => {
      // A root application, then a prefixed one, both on the same adapter
      routeTo('/hello');
      adapter.setNotFoundHandler(notFoundHandler('root'));
      routeTo('/api/hello');
      adapter.setNotFoundHandler(notFoundHandler('api'), 'api');

      expect((await request(port, { path: '/hello' })).text).toBe(
        'route /hello',
      );
      expect((await request(port, { path: '/api/hello' })).text).toBe(
        'route /api/hello',
      );
      for (const path of ['/api', '/api/missing', '/apiary', '/missing']) {
        expect((await request(port, { path })).status).toBe(404);
      }
      expect(handledBy).toEqual([
        'api GET /api',
        'api GET /api/missing',
        'root GET /apiary',
        'root GET /missing',
      ]);
    });
  });

  describe('registerParserMiddleware', () => {
    const parserNames = (useSpy: { mock: { calls: any[][] } }) =>
      useSpy.mock.calls.map(([parser]) => parser.name);

    it('should register the json and urlencoded parsers', () => {
      const useSpy = vi.spyOn(adapter.getInstance(), 'use');

      adapter.registerParserMiddleware();

      expect(parserNames(useSpy)).toEqual(['jsonParser', 'urlencodedParser']);
    });

    it('should register them only once', () => {
      adapter.registerParserMiddleware();
      const useSpy = vi.spyOn(adapter.getInstance(), 'use');

      adapter.registerParserMiddleware(undefined, true);

      expect(useSpy).not.toHaveBeenCalled();
    });

    it('should not register a default parser over one registered through useBodyParser()', () => {
      adapter.useBodyParser('json', false, { limit: '1mb' });
      const useSpy = vi.spyOn(adapter.getInstance(), 'use');

      adapter.registerParserMiddleware();

      expect(parserNames(useSpy)).toEqual(['urlencodedParser']);
    });

    describe('when parsing requests', () => {
      let port: number;

      const echo = () =>
        adapter.post('/', (req: NodeRequest, res: NodeResponse) =>
          adapter.reply(res, {
            body: req.body,
            rawBody: req.rawBody?.toString('base64') ?? null,
          }),
        );
      const post = (contentType: string, body: string | Buffer) =>
        request(port, {
          method: 'POST',
          headers: { 'content-type': contentType },
          body,
        }).then(res => JSON.parse(res.text));

      beforeEach(async () => {
        port = await startServer();
      });

      it('should parse json and extended urlencoded bodies', async () => {
        adapter.registerParserMiddleware();
        echo();

        expect(
          await post('application/json', '{"name":"Kamil","langs":["pl"]}'),
        ).toEqual({ body: { name: 'Kamil', langs: ['pl'] }, rawBody: null });
        expect(
          await post(
            'application/x-www-form-urlencoded',
            'user[name]=Kamil&user[langs][]=pl&user[langs][]=en',
          ),
        ).toEqual({
          body: { user: { name: 'Kamil', langs: ['pl', 'en'] } },
          rawBody: null,
        });
      });

      it('should expose the exact bytes of the body as req.rawBody when rawBody is true', async () => {
        adapter.registerParserMiddleware(undefined, true);
        echo();
        const json = Buffer.from('{ "name" : "zażółć" }\r\n');
        const form = Buffer.from('name=za%C5%BC%C3%B3%C5%82%C4%87&x=1+2');

        const jsonResult = await post('application/json', json);
        const formResult = await post(
          'application/x-www-form-urlencoded',
          form,
        );

        expect(jsonResult.body).toEqual({ name: 'zażółć' });
        expect(Buffer.from(jsonResult.rawBody, 'base64')).toEqual(json);
        expect(formResult.body).toEqual({ name: 'zażółć', x: '1 2' });
        expect(Buffer.from(formResult.rawBody, 'base64')).toEqual(form);
      });
    });
  });

  describe('useBodyParser', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    // Registered after the parser, which has to run first
    const echo = () =>
      adapter.post('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, {
          body: Buffer.isBuffer(req.body)
            ? { base64: req.body.toString('base64') }
            : req.body,
          rawBody: req.rawBody?.toString('base64') ?? null,
        }),
      );
    const post = (contentType: string, body: string | Buffer) =>
      request(port, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
      });

    it('should return the adapter', () => {
      expect(adapter.useBodyParser('json', false)).toBe(adapter);
    });

    it('should read text bodies into a string with the "text" parser', async () => {
      adapter.useBodyParser('text', false);
      echo();

      const res = await post('text/plain', 'Zażółć gęślą jaźń');

      expect(JSON.parse(res.text)).toEqual({
        body: 'Zażółć gęślą jaźń',
        rawBody: null,
      });
    });

    it('should read binary bodies into a Buffer with the "raw" parser', async () => {
      adapter.useBodyParser('raw', false);
      echo();
      const payload = Buffer.from([0x00, 0xff, 0x10, 0x80]);

      const res = await post('application/octet-stream', payload);

      expect(JSON.parse(res.text).body).toEqual({
        base64: payload.toString('base64'),
      });
    });

    it('should parse json bodies with the given options', async () => {
      adapter.useBodyParser('json', false, { limit: 16 });
      echo();

      const small = await post('application/json', '{"a":1}');
      const tooLarge = await post('application/json', '{"a":"0123456789"}');

      expect(JSON.parse(small.text).body).toEqual({ a: 1 });
      expect(tooLarge.status).toBe(413);
    });

    it('should parse urlencoded bodies with the given options', async () => {
      adapter.useBodyParser('urlencoded', false, { extended: false });
      echo();

      const res = await post(
        'application/x-www-form-urlencoded',
        'user[name]=Kamil&tag=a&tag=b',
      );

      expect(JSON.parse(res.text).body).toEqual({
        'user[name]': 'Kamil',
        tag: ['a', 'b'],
      });
    });

    it('should expose the exact bytes of the body as req.rawBody when rawBody is true', async () => {
      adapter.useBodyParser('text', true);
      echo();
      const payload = Buffer.from('Zażółć\r\n  gęślą jaźń ');

      const res = await post('text/plain; charset=utf-8', payload);
      const { body, rawBody } = JSON.parse(res.text);

      expect(body).toBe(payload.toString());
      expect(Buffer.from(rawBody, 'base64')).toEqual(payload);
    });
  });

  describe('enableCors', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    const routeTo = (path: string) =>
      adapter.all(path, (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'ok'),
      );
    const preflight = (path: string, origin: string) =>
      request(port, {
        method: 'OPTIONS',
        path,
        headers: { origin, 'access-control-request-method': 'PUT' },
      });

    it('should answer a preflight request with the CORS headers', async () => {
      adapter.enableCors();
      routeTo('/cats');

      const res = await preflight('/cats', 'http://client.test');

      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-methods']).toContain('PUT');
    });

    it('should add the CORS headers to the responses of the routes', async () => {
      adapter.enableCors();
      routeTo('/cats');

      const res = await request(port, {
        path: '/cats',
        headers: { origin: 'http://client.test' },
      });

      expect(res.text).toBe('ok');
      expect(res.headers['access-control-allow-origin']).toBe('*');
    });

    it('should apply the given options', async () => {
      adapter.enableCors({
        origin: 'http://client.test',
        credentials: true,
        methods: ['GET', 'PUT'],
      });
      routeTo('/cats');

      const res = await preflight('/cats', 'http://client.test');

      expect(res.headers['access-control-allow-origin']).toBe(
        'http://client.test',
      );
      expect(res.headers['access-control-allow-credentials']).toBe('true');
      expect(res.headers['access-control-allow-methods']).toContain('PUT');
      expect(res.headers['access-control-allow-methods']).not.toContain(
        'DELETE',
      );
    });

    it('should accept an options delegate', async () => {
      adapter.enableCors((req: NodeRequest, callback) =>
        callback(null, {
          origin: req.headers.origin === 'http://trusted.test',
        }),
      );
      routeTo('/cats');
      const get = (origin: string) =>
        request(port, { path: '/cats', headers: { origin } });

      const trusted = await get('http://trusted.test');
      const untrusted = await get('http://untrusted.test');

      expect(trusted.headers['access-control-allow-origin']).toBe(
        'http://trusted.test',
      );
      expect(untrusted.text).toBe('ok');
      expect(untrusted.headers['access-control-allow-origin']).toBeUndefined();
    });

    describe('with async callbacks', () => {
      const lookupError = new Error('Tenant lookup failed');
      const rejecting = async () => {
        throw lookupError;
      };
      const get = () =>
        request(port, {
          path: '/cats',
          headers: { origin: 'https://shop.example' },
        });

      // Registered after the CORS middleware, as Nest does
      const serve = () => {
        routeTo('/cats');
        adapter.setErrorHandler(
          (err: Error, _req: NodeRequest, res: NodeResponse, _next: Next) =>
            adapter.reply(res, err.message, 500),
        );
      };

      it.each([
        ['an origin function', { origin: rejecting }],
        ['an options delegate', rejecting],
        [
          'the origin function of delegated options',
          (_req: unknown, callback: Function) =>
            callback(null, { origin: rejecting }),
        ],
      ])('should fail the request when %s rejects', async (_, options) => {
        adapter.enableCors(options as any);
        serve();

        const res = await get();

        expect(res.status).toBe(500);
        expect(res.text).toBe('Tenant lookup failed');
      });

      it('should apply the origin an async origin function passes on', async () => {
        adapter.enableCors({
          origin: async (origin, callback) => {
            await Promise.resolve();
            callback(null, origin);
          },
        });
        serve();

        const res = await get();

        expect(res.text).toBe('ok');
        expect(res.headers['access-control-allow-origin']).toBe(
          'https://shop.example',
        );
      });

      it('should log a rejection after the origin was passed on', async () => {
        const logError = vi
          .spyOn(adapter['logger'], 'error')
          .mockImplementation(() => {});
        adapter.enableCors({
          origin: async (origin, callback) => {
            callback(null, origin);
            throw lookupError;
          },
        });
        serve();

        const res = await get();

        expect(res.text).toBe('ok');
        await vi.waitFor(() =>
          expect(logError).toHaveBeenCalledWith(lookupError),
        );
      });
    });
  });

  describe('useStaticAssets', () => {
    let rootDir: string;
    let publicDir: string;

    beforeAll(() => {
      rootDir = mkdtempSync(join(tmpdir(), 'nest-node-adapter-static-'));
      publicDir = join(rootDir, 'public');
      mkdirSync(publicDir);
      writeFileSync(join(publicDir, 'hello.txt'), 'Hello from a file');
      writeFileSync(join(rootDir, 'secret.txt'), 'top secret');
    });

    afterAll(() => rmSync(rootDir, { recursive: true, force: true }));

    it('should serve the files of the directory', async () => {
      adapter.useStaticAssets(publicDir);
      const port = await startServer();

      const res = await request(port, { path: '/hello.txt' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.text).toBe('Hello from a file');
    });

    it('should serve the files under the prefix only', async () => {
      adapter.useStaticAssets(publicDir, { prefix: '/static' });
      const port = await startServer();

      const prefixed = await request(port, { path: '/static/hello.txt' });
      const unprefixed = await request(port, { path: '/hello.txt' });

      expect(prefixed.status).toBe(200);
      expect(prefixed.text).toBe('Hello from a file');
      expect(unprefixed.status).toBe(404);
    });

    it('should pass the options on to serve-static', async () => {
      adapter.useStaticAssets(publicDir, {
        prefix: '/static',
        extensions: ['txt'],
      });
      const port = await startServer();

      const res = await request(port, { path: '/static/hello' });

      expect(res.status).toBe(200);
      expect(res.text).toBe('Hello from a file');
    });

    it('should end only the response when setHeaders throws', async () => {
      const logError = vi
        .spyOn(adapter['logger'], 'error')
        .mockImplementation(() => {});
      const headerError = new Error('Invalid character in header content');
      adapter.useStaticAssets(publicDir, {
        setHeaders: () => {
          throw headerError;
        },
      });
      adapter.get('/', (_req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'ok'),
      );
      const port = await startServer();

      await expect(request(port, { path: '/hello.txt' })).rejects.toThrow();
      expect(logError).toHaveBeenCalledWith(headerError);
      expect((await request(port)).text).toBe('ok');
    });

    it('should log a rejection of an async setHeaders', async () => {
      const logError = vi
        .spyOn(adapter['logger'], 'error')
        .mockImplementation(() => {});
      const headerError = new Error('Lookup failed');
      adapter.useStaticAssets(publicDir, {
        setHeaders: async () => {
          throw headerError;
        },
      });
      const port = await startServer();

      const res = await request(port, { path: '/hello.txt' });

      expect(res.text).toBe('Hello from a file');
      await vi.waitFor(() =>
        expect(logError).toHaveBeenCalledWith(headerError),
      );
    });

    it('should call setHeaders with the arguments and receiver send gives it', async () => {
      const setHeaders = vi.fn((res: any) => {
        res.setHeader('X-Report', 'yes');
      });
      adapter.useStaticAssets(publicDir, { prefix: '/static', setHeaders });
      const port = await startServer();

      const res = await request(port, { path: '/static/hello.txt' });

      expect(res.headers['x-report']).toBe('yes');
      expect(setHeaders).toHaveBeenCalledWith(
        expect.anything(),
        join(publicDir, 'hello.txt'),
        expect.objectContaining({ size: 17 }),
      );
      // send's SendStream
      expect(setHeaders.mock.contexts[0]).toBeInstanceOf(EventEmitter);
    });

    describe('with middleware mounted on a subdirectory', () => {
      beforeAll(() => {
        mkdirSync(join(publicDir, 'payroll'));
        writeFileSync(join(publicDir, 'payroll', 'a.csv'), 'salaries');
      });

      const deny = (req: NodeRequest, res: NodeResponse) => {
        res.statusCode = 401;
        res.end();
      };

      it.each([
        '/static/payroll/a.csv',
        '/static/%70ayroll/a.csv',
        '/static//payroll/a.csv',
        '/static/payroll%2Fa.csv',
        '/static/./payroll/a.csv',
        '/static/x/../payroll/a.csv',
        '/static/payroll%5Ca.csv',
      ])('should not serve %s past that middleware', async path => {
        adapter.use('/static/payroll', deny);
        adapter.useStaticAssets(publicDir, { prefix: '/static' });
        const port = await startServer();

        const res = await request(port, { path });

        expect(res.status).not.toBe(200);
        expect(res.text).not.toContain('salaries');
      });

      it('should still serve the other files, with their query string', async () => {
        adapter.use('/static/payroll', deny);
        adapter.useStaticAssets(publicDir, { prefix: '/static' });
        const port = await startServer();

        const res = await request(port, { path: '/static/%68ello.txt?v=1' });

        expect(res.status).toBe(200);
        expect(res.text).toBe('Hello from a file');
      });
    });

    it.each([
      '/static/../secret.txt',
      '/static/%2e%2e/secret.txt',
      '/static/..%2fsecret.txt',
    ])(
      'should not serve a file outside of the directory for %s',
      async path => {
        adapter.useStaticAssets(publicDir, { prefix: '/static' });
        const port = await startServer();

        const res = await request(port, { path });

        expect(res.status).not.toBe(200);
        expect(res.text).not.toContain('top secret');
      },
    );
  });

  describe('registerSecurityHook', () => {
    // As Nest's exception layer does (see mapException), which answers the
    // router's URIError with a 400
    const answerRejectedWith400 = () =>
      adapter.setErrorHandler(
        (err: unknown, req: NodeRequest, res: NodeResponse, next: Next) => {
          if (!(err instanceof URIError)) {
            return next(err);
          }
          res.statusCode = 400;
          res.end();
        },
      );

    it('should run the hook as a middleware, and for the headers of a request the router rejects', async () => {
      const port = await startServer();
      const seen: string[] = [];
      adapter.registerSecurityHook((req, res) => {
        seen.push(req.url!);
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        return undefined;
      });
      adapter.get('/:id', (req: NodeRequest, res: NodeResponse) =>
        res.end('ok'),
      );
      answerRejectedWith400();

      const ok = await request(port, { path: '/1' });
      const malformed = await request(port, { path: '/%E0%A4%A' });

      expect(ok.status).toBe(200);
      expect(ok.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(malformed.status).toBe(400);
      expect(malformed.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(seen).toEqual(['/1', '/%E0%A4%A']);
    });

    it('should still answer a rejected request when the hook throws', async () => {
      const port = await startServer();
      adapter.registerSecurityHook(req => {
        if (req.url!.includes('%')) {
          throw new TypeError('cannot read the params of a rejected request');
        }
        return undefined;
      });
      answerRejectedWith400();

      const res = await request(port, { path: '/%E0%A4%A' });

      expect(res.status).toBe(400);
    });
  });

  describe('createMiddlewareFactory', () => {
    // Routes passed to "forRoutes()" as plain strings carry no request method
    // (see RoutesMapper.getRouteInfoFromPath)
    const NO_REQUEST_METHOD = -1 as RequestMethod;
    let port: number;
    let calls: string[];

    beforeEach(async () => {
      port = await startServer();
      calls = [];
    });

    const register = (requestMethod: RequestMethod, path: string) =>
      adapter.createMiddlewareFactory(requestMethod)(
        path,
        (req: NodeRequest, res: NodeResponse, next: Next) => {
          calls.push(`${req.method} ${req.originalUrl}`);
          next();
        },
      );
    // Registered after the middleware, which has to run first
    const answerEverything = () =>
      adapter.use((req: NodeRequest, res: NodeResponse) => res.end('done'));
    const send = async (...requests: [method: string, path: string][]) => {
      for (const [method, path] of requests) {
        await request(port, { method, path });
      }
    };

    it('should run a middleware registered for a method for that method (and HEAD for GET), on the exact path', async () => {
      register(RequestMethod.GET, '/users');
      answerEverything();

      await send(
        ['GET', '/users'],
        ['GET', '/users/'],
        ['HEAD', '/users'],
        ['POST', '/users'],
        ['GET', '/users/1'],
        ['GET', '/usersx'],
      );

      expect(calls).toEqual(['GET /users', 'GET /users/', 'HEAD /users']);
    });

    it('should run a middleware registered for RequestMethod.ALL for every method, on the exact path', async () => {
      register(RequestMethod.ALL, '/users');
      answerEverything();

      await send(
        ['GET', '/users'],
        ['POST', '/users'],
        ['DELETE', '/users'],
        ['GET', '/users/1'],
      );

      expect(calls).toEqual(['GET /users', 'POST /users', 'DELETE /users']);
    });

    it('should mount a middleware registered with no method (-1) on the path, for every method and sub-path', async () => {
      register(NO_REQUEST_METHOD, '/users');
      answerEverything();

      await send(
        ['GET', '/users'],
        ['POST', '/users/1/posts'],
        ['GET', '/usersx'],
        ['GET', '/other'],
      );

      expect(calls).toEqual(['GET /users', 'POST /users/1/posts']);
    });

    it('should hand a mounted middleware the URL relative to its path, and restore it afterwards', async () => {
      adapter.createMiddlewareFactory(NO_REQUEST_METHOD)(
        '/api',
        (req: NodeRequest, res: NodeResponse, next: Next) => {
          res.setHeader('x-mounted', `${req.baseUrl} ${req.url}`);
          next();
        },
      );
      adapter.use((req: NodeRequest, res: NodeResponse) =>
        res.end(`${req.baseUrl} ${req.url}`),
      );

      const res = await request(port, { path: '/api/users?page=2' });

      expect(res.headers['x-mounted']).toBe('/api /users?page=2');
      expect(res.text).toBe(' /api/users?page=2');
    });

    it('should expose the parameters of the middleware path', async () => {
      adapter.createMiddlewareFactory(RequestMethod.GET)(
        '/users/:id',
        (req: NodeRequest, res: NodeResponse, next: Next) => {
          res.setHeader('x-user-id', req.params.id);
          next();
        },
      );
      answerEverything();

      const res = await request(port, { path: '/users/42' });

      expect(res.headers['x-user-id']).toBe('42');
    });

    it('should run a middleware for an exact-match path ("$") on that path only, with or without a trailing slash, for every method', async () => {
      register(NO_REQUEST_METHOD, '/api$');
      answerEverything();

      await send(
        ['GET', '/api'],
        ['POST', '/api?x=1'],
        ['GET', '/api/'],
        ['GET', '/api/users'],
        ['GET', '/apix'],
      );

      // "/api" also matches "/api/", as routes do (and as on Express)
      expect(calls).toEqual(['GET /api', 'POST /api?x=1', 'GET /api/']);
    });

    it('should filter an exact-match path ("$") by method', async () => {
      register(RequestMethod.GET, '/api$');
      answerEverything();

      await send(['GET', '/api'], ['POST', '/api']);

      expect(calls).toEqual(['GET /api']);
    });

    it('should register the middleware itself on the exact-match path', () => {
      // The core runs a middleware once per request when more than one of
      // its paths match ("/api" and "/api/{*path}" both match "/api/")
      const useExact = vi.spyOn(adapter.getInstance(), 'useExact');
      const middleware = () => {};

      adapter.createMiddlewareFactory(NO_REQUEST_METHOD)('/api$', middleware);

      expect(useExact).toHaveBeenCalledExactlyOnceWith(
        undefined,
        '/api',
        middleware,
      );
    });

    it("should not run the route when the middleware calls next('router'), as Express does", async () => {
      const route = vi.fn((req: NodeRequest, res: NodeResponse) =>
        res.end('route'),
      );
      adapter.createMiddlewareFactory(RequestMethod.GET)(
        '/admin',
        (req: NodeRequest, res: NodeResponse, next: Next) =>
          next(req.headers['x-auth'] ? undefined : 'router'),
      );
      adapter.get('/admin', route);

      const denied = await request(port, { path: '/admin' });
      expect(denied.status).toBe(404);
      expect(denied.text).toBe('Cannot GET /admin');
      expect(route).not.toHaveBeenCalled();

      const allowed = await request(port, {
        path: '/admin',
        headers: { 'x-auth': '1' },
      });
      expect(allowed.text).toBe('route');
    });

    it('should throw a TypeError for an invalid path', () => {
      const printError = vi
        .spyOn(LegacyRouteConverter, 'printError')
        .mockImplementation(() => {});
      const factory = adapter.createMiddlewareFactory(RequestMethod.GET);

      expect(() => factory('/users/:', () => {})).toThrow(TypeError);
      expect(printError).toHaveBeenCalledWith('/users/:');
    });
  });

  describe('applyVersionFilter', () => {
    let handler: ReturnType<typeof vi.fn>;
    let next: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      handler = vi.fn();
      next = vi.fn();
    });

    const call = (
      versioned: (req: any, res: any, next: () => void) => unknown,
      headers: Record<string, string> = {},
    ) => {
      const req = { headers };
      const res = {};
      versioned(req, res, next);
      return { req, res };
    };

    it('should always call the handler with URI versioning, as the version is in the path', () => {
      const versioned = adapter.applyVersionFilter(handler, '1', {
        type: VersioningType.URI,
      });

      const { req, res } = call(versioned, { 'x-api-version': '2' });

      expect(handler).toHaveBeenCalledExactlyOnceWith(req, res, next);
      expect(next).not.toHaveBeenCalled();
    });

    it.each<[string, VersioningOptions]>([
      ['HEADER', { type: VersioningType.HEADER, header: 'X-API-Version' }],
      ['MEDIA_TYPE', { type: VersioningType.MEDIA_TYPE, key: 'v=' }],
      ['CUSTOM', { type: VersioningType.CUSTOM, extractor: () => '2' }],
    ])(
      'should always call the handler of a VERSION_NEUTRAL route (%s versioning)',
      (_, versioningOptions) => {
        const versioned = adapter.applyVersionFilter(
          handler,
          VERSION_NEUTRAL,
          versioningOptions,
        );

        call(versioned);
        call(versioned, { 'x-api-version': '2', accept: 'text/html;v=2' });

        expect(handler).toHaveBeenCalledTimes(2);
        expect(next).not.toHaveBeenCalled();
      },
    );

    describe('with HEADER versioning', () => {
      const options: VersioningOptions = {
        type: VersioningType.HEADER,
        header: 'X-API-Version',
      };

      it('should call the handler when the header carries the version', () => {
        const versioned = adapter.applyVersionFilter(handler, '1', options);

        const { req, res } = call(versioned, { 'x-api-version': '1' });

        expect(handler).toHaveBeenCalledExactlyOnceWith(req, res, next);
        expect(next).not.toHaveBeenCalled();
      });

      it('should call next() for another version, or no version', () => {
        const versioned = adapter.applyVersionFilter(handler, '1', options);

        call(versioned, { 'x-api-version': '2' });
        call(versioned);

        expect(handler).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledTimes(2);
      });

      it('should call the handler when the header carries one of the versions', () => {
        const versioned = adapter.applyVersionFilter(
          handler,
          ['1', '2'],
          options,
        );

        call(versioned, { 'x-api-version': '2' });
        call(versioned, { 'x-api-version': '3' });

        expect(handler).toHaveBeenCalledOnce();
        expect(next).toHaveBeenCalledOnce();
      });

      it('should call the handler without a version only when the versions include VERSION_NEUTRAL', () => {
        call(
          adapter.applyVersionFilter(handler, [VERSION_NEUTRAL, '2'], options),
        );
        expect(handler).toHaveBeenCalledOnce();

        call(adapter.applyVersionFilter(handler, ['1', '2'], options));
        expect(next).toHaveBeenCalledOnce();
      });
    });

    describe('with MEDIA_TYPE versioning', () => {
      const options: VersioningOptions = {
        type: VersioningType.MEDIA_TYPE,
        key: 'v=',
      };

      it('should call the handler when the Accept header carries the version', () => {
        const versioned = adapter.applyVersionFilter(handler, '1', options);

        call(versioned, { accept: 'application/json;v=1' });

        expect(handler).toHaveBeenCalledOnce();
        expect(next).not.toHaveBeenCalled();
      });

      it('should call next() for another version, or no version', () => {
        const versioned = adapter.applyVersionFilter(handler, '1', options);

        call(versioned, { accept: 'application/json;v=2' });
        call(versioned, { accept: 'application/json' });
        call(versioned);

        expect(handler).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledTimes(3);
      });

      it('should call the handler when the Accept header carries one of the versions', () => {
        const versioned = adapter.applyVersionFilter(
          handler,
          ['1', '2'],
          options,
        );

        call(versioned, { accept: 'text/html, application/json;v=2' });
        call(versioned, { accept: 'application/json;v=3' });

        expect(handler).toHaveBeenCalledOnce();
        expect(next).toHaveBeenCalledOnce();
      });

      it('should call the handler without a version only when the versions include VERSION_NEUTRAL', () => {
        call(
          adapter.applyVersionFilter(handler, [VERSION_NEUTRAL, '2'], options),
          { accept: 'application/json' },
        );
        expect(handler).toHaveBeenCalledOnce();

        call(adapter.applyVersionFilter(handler, ['1', '2'], options), {
          accept: 'application/json',
        });
        expect(next).toHaveBeenCalledOnce();
      });
    });

    describe('with CUSTOM versioning', () => {
      it.each<[string | string[], string | string[], boolean]>([
        ['1', '1', true],
        ['1', '2', false],
        ['2', ['3', '2'], true],
        ['2', ['3'], false],
        [['1', '2'], '2', true],
        [['1', '2'], '3', false],
        [['1', '2'], ['3', '2'], true],
        [['1', '2'], ['3', '4'], false],
      ])(
        'should match the version %j against the extracted version %j: %s',
        (version, extracted, matches) => {
          const extractor = vi.fn(() => extracted);
          const versioned = adapter.applyVersionFilter(handler, version, {
            type: VersioningType.CUSTOM,
            extractor,
          });

          const { req } = call(versioned);

          expect(extractor).toHaveBeenCalledWith(req);
          expect(handler).toHaveBeenCalledTimes(matches ? 1 : 0);
          expect(next).toHaveBeenCalledTimes(matches ? 0 : 1);
        },
      );
    });

    it('should throw when the version does not match and there is no next handler', () => {
      const versioned = adapter.applyVersionFilter(handler, '1', {
        type: VersioningType.HEADER,
        header: 'X-API-Version',
      });

      expect(() =>
        versioned({ headers: { 'x-api-version': '2' } }, {}, undefined as any),
      ).toThrow(InternalServerErrorException);
    });

    it('should throw for an unsupported versioning type', () => {
      expect(() =>
        adapter.applyVersionFilter(handler, '1', { type: 99 } as any),
      ).toThrow('Unsupported versioning options');
    });

    it('should let the handlers of the versions of a route pass requests on to each other', async () => {
      const port = await startServer();
      const options: VersioningOptions = {
        type: VersioningType.HEADER,
        header: 'X-API-Version',
      };
      for (const version of ['1', '2']) {
        adapter.get(
          '/cats',
          adapter.applyVersionFilter(
            (req: NodeRequest, res: NodeResponse) =>
              adapter.reply(res, `v${version}`),
            version,
            options,
          ),
        );
      }
      const get = (version: string) =>
        request(port, {
          path: '/cats',
          headers: { 'x-api-version': version },
        });

      expect((await get('1')).text).toBe('v1');
      expect((await get('2')).text).toBe('v2');
      expect((await get('3')).status).toBe(404);
    });
  });

  describe('mapException', () => {
    it('should return an HttpException as is', () => {
      const exception = new HttpException(
        { message: 'invalid signature' },
        401,
      );

      expect(adapter.mapException(exception)).toBe(exception);
    });

    it.each([
      // As the body parsers and the router raise them
      createHttpError(400, new SyntaxError('Unexpected end of JSON input')),
      Object.assign(new URIError('URI malformed'), { status: 400 }),
    ])(
      'should map a $name with a 400 status to a BadRequestException',
      error => {
        const result = adapter.mapException(error) as BadRequestException;

        expect(result).toBeInstanceOf(BadRequestException);
        expect(result.message).toBe(error.message);
        expect(result.cause).toBe(error);
      },
    );

    it.each([
      // e.g. a middleware that decodes a query param, or parses a header
      new SyntaxError('Unexpected token in config/internal.json'),
      new URIError('URI malformed'),
    ])('should not map a $name without a status', error => {
      expect(adapter.mapException(error)).toBe(error);
    });

    it('should not map a SyntaxError of another status', () => {
      const error = Object.assign(new SyntaxError('internal detail'), {
        status: 500,
      });

      expect(adapter.mapException(error)).toBe(error);
    });

    it('should map an http-errors error to an HttpException with its status', () => {
      const error = createHttpError(413, 'request entity too large');
      const result = adapter.mapException(error) as HttpException;

      expect(result).toBeInstanceOf(HttpException);
      expect(result.getStatus()).toBe(413);
      expect(result.getResponse()).toBe('request entity too large');
      expect(result.cause).toBe(error);
    });

    it('should map an error shaped like an http-errors error the same way', () => {
      // As csrf and many other Express middleware raise them
      const error = Object.assign(new Error('invalid csrf token'), {
        status: 403,
        statusCode: 403,
        expose: true,
        code: 'EBADCSRFTOKEN',
      });
      const result = adapter.mapException(error) as HttpException;

      expect(result.getStatus()).toBe(403);
      expect(result.getResponse()).toBe('invalid csrf token');
      expect(result.cause).toBe(error);
    });

    it('should not expose the message of an http-errors error with expose: false', () => {
      const error = createHttpError(404, 'internal detail', { expose: false });
      const result = adapter.mapException(error) as HttpException;

      expect(result.getStatus()).toBe(404);
      expect(result.getResponse()).toBe('Not Found');
    });

    it.each([500, 503])(
      'should not map an http-errors error with status %i',
      status => {
        const error = createHttpError(status, 'internal detail');

        expect(adapter.mapException(error)).toBe(error);
      },
    );

    it('should return a plain error unchanged', () => {
      const error = new Error('boom');

      expect(adapter.mapException(error)).toBe(error);
    });

    it('should map the errors of the body parsers and of malformed URLs to client errors', async () => {
      const port = await startServer();
      adapter.useBodyParser('json', false, { limit: 32 });
      adapter.post('/items', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, req.body),
      );
      adapter.get('/items/:id', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, req.params),
      );
      adapter.setErrorHandler(
        (err: unknown, req: NodeRequest, res: NodeResponse, next: Next) => {
          // What Nest's exception filter answers
          const mapped = adapter.mapException(err) as any;
          const status =
            mapped instanceof HttpException
              ? mapped.getStatus()
              : (mapped.statusCode ?? 500);
          adapter.reply(
            res,
            { badRequest: mapped instanceof BadRequestException },
            status,
          );
        },
      );
      const postJson = (body: string) =>
        request(port, {
          method: 'POST',
          path: '/items',
          headers: { 'content-type': 'application/json' },
          body,
        });

      const invalidJson = await postJson('{"name":');
      const tooLarge = await postJson(JSON.stringify({ name: 'x'.repeat(64) }));
      const malformedUrl = await request(port, { path: '/items/%FF' });

      expect(invalidJson.status).toBe(400);
      expect(JSON.parse(invalidJson.text)).toEqual({ badRequest: true });
      expect(tooLarge.status).toBe(413);
      expect(malformedUrl.status).toBe(400);
      expect(JSON.parse(malformedUrl.text)).toEqual({ badRequest: true });
    });
  });

  describe('initHttpServer', () => {
    const describeRequest = (req: NodeRequest, res: NodeResponse) =>
      adapter.reply(res, {
        request: req instanceof NodeRequest,
        response: res instanceof NodeResponse,
        protocol: req.protocol,
      });

    it('should create an http server handing NodeRequest and NodeResponse objects to the handlers', async () => {
      const port = await startServer();
      adapter.get('/', describeRequest);

      const res = await request(port);

      expect(adapter.getHttpServer()).toBeInstanceOf(http.Server);
      expect(JSON.parse(res.text)).toEqual({
        request: true,
        response: true,
        protocol: 'http',
      });
    });

    it('should create an https server when given httpsOptions', async () => {
      const port = await startServer({ httpsOptions: { key, cert } });
      adapter.get('/', describeRequest);

      const body = await new Promise<string>((resolve, reject) => {
        https
          .get(
            {
              host: '127.0.0.1',
              port,
              path: '/',
              agent: false,
              rejectUnauthorized: false,
            },
            res => {
              let data = '';
              res.setEncoding('utf8');
              res.on('data', chunk => (data += chunk));
              res.on('end', () => resolve(data));
            },
          )
          .on('error', reject);
      });

      expect(adapter.getHttpServer()).toBeInstanceOf(https.Server);
      expect(JSON.parse(body)).toEqual({
        request: true,
        response: true,
        protocol: 'https',
      });
    });

    describe('forceCloseConnections', () => {
      // Node.js closes idle keep-alive connections itself when the server
      // closes, so these tests hold a request open
      const holdRequestOpen = () => {
        let pending!: (res: NodeResponse) => void;
        const received = new Promise<NodeResponse>(
          resolve => (pending = resolve),
        );
        adapter.get('/', (req: NodeRequest, res: NodeResponse) => pending(res));
        return received;
      };

      it('should destroy the open connections on close()', async () => {
        const port = await startServer({ forceCloseConnections: true });
        const received = holdRequestOpen();
        const response = request(port);
        response.catch(() => {});

        await received;
        await adapter.close();

        await expect(response).rejects.toThrow();
      });

      it('should let the requests in flight finish when not enabled', async () => {
        const port = await startServer();
        const received = holdRequestOpen();
        const response = request(port);

        const res = await received;
        let closed = false;
        const closing = Promise.resolve(adapter.close()).then(
          () => (closed = true),
        );
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(closed).toBe(false);
        res.end('done');
        expect((await response).text).toBe('done');
        await closing;
      });
    });

    describe('return503OnClosing', () => {
      const routeToRoot = () =>
        adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
          adapter.reply(res, 'ok'),
        );

      it('should answer 503 and close the connection once shutting down', async () => {
        const port = await startServer({ return503OnClosing: true });
        routeToRoot();
        const agent = new http.Agent({ keepAlive: true });

        try {
          const before = await request(port, { agent });
          adapter.beforeClose();
          const after = await request(port, { agent });

          expect(before.status).toBe(200);
          expect(before.headers.connection).toBe('keep-alive');
          expect(after.status).toBe(503);
          expect(after.headers.connection).toBe('close');
          expect(after.headers['content-type']).toBe(
            'text/plain; charset=utf-8',
          );
          expect(after.text).toBe('Service Unavailable');
        } finally {
          agent.destroy();
        }
      });

      it('should answer 503 before the middleware registered after initHttpServer()', async () => {
        const port = await startServer({ return503OnClosing: true });
        const middleware = vi.fn((req: unknown, res: unknown, next: Next) =>
          next(),
        );
        adapter.use(middleware);
        routeToRoot();

        adapter.beforeClose();
        const res = await request(port);

        expect(res.status).toBe(503);
        expect(middleware).not.toHaveBeenCalled();
      });

      it('should leave kept-alive connections open during the shutdown hooks with forceCloseConnections', async () => {
        const port = await startServer({
          return503OnClosing: true,
          forceCloseConnections: true,
        });
        routeToRoot();
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

        try {
          await request(port, { agent });
          // Only close() destroys the open connections
          adapter.beforeClose();
          const during = await request(port, { agent });

          expect(during.status).toBe(503);
          expect(during.headers.connection).toBe('close');
        } finally {
          agent.destroy();
        }
      });

      it('should keep serving requests while shutting down when not enabled', async () => {
        const port = await startServer();
        routeToRoot();

        adapter.beforeClose();
        const res = await request(port);

        expect(res.status).toBe(200);
        expect(res.text).toBe('ok');
      });
    });

    describe('kept-alive connections while shutting down', () => {
      it('should close the connection of a response sent once shutting down', async () => {
        const port = await startServer();
        adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
          adapter.reply(res, 'ok'),
        );
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

        try {
          const before = await request(port, { agent });
          adapter.beforeClose();
          const during = await request(port, { agent });

          expect(before.headers.connection).toBe('keep-alive');
          expect(during.status).toBe(200);
          expect(during.text).toBe('ok');
          expect(during.headers.connection).toBe('close');
        } finally {
          agent.destroy();
        }
      });

      it('should close once the requests in flight are answered, without waiting for their connections to time out', async () => {
        const port = await startServer();
        // Far longer than the test may take
        adapter.getHttpServer().keepAliveTimeout = 60_000;
        let pending!: (res: NodeResponse) => void;
        const received = new Promise<NodeResponse>(
          resolve => (pending = resolve),
        );
        adapter.get('/', (req: NodeRequest, res: NodeResponse) => pending(res));
        const agent = new http.Agent({ keepAlive: true });

        try {
          const response = request(port, { agent });
          const res = await received;
          const closing = adapter.close();
          res.end('done');

          expect((await response).headers.connection).toBe('close');
          await closing;
        } finally {
          agent.destroy();
        }
      });
    });
  });

  describe('listen / close', () => {
    it('should listen on the given port and host, and call back once bound', async () => {
      adapter.initHttpServer({});

      const server = await new Promise<http.Server>(resolve => {
        const listening = adapter.listen(0, '127.0.0.1', () =>
          resolve(listening),
        );
      });

      expect(server).toBe(adapter.getHttpServer());
      expect(server.listening).toBe(true);
      expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
    });

    it('should close the server', async () => {
      await startServer();

      await adapter.close();

      expect(adapter.getHttpServer().listening).toBe(false);
    });

    it('should do nothing on close() without a server', () => {
      expect(adapter.close()).toBeUndefined();
    });
  });

  describe('request and response hooks', () => {
    it('should run the request hook first, and route the request once it calls done()', async () => {
      const port = await startServer();
      const calls: string[] = [];
      adapter.setOnRequestHook((req, res, done) => {
        calls.push(`hook ${req.url}`);
        setImmediate(done);
      });
      adapter.get('/cats', (req: NodeRequest, res: NodeResponse) => {
        calls.push('route');
        adapter.reply(res, 'ok');
      });

      const res = await request(port, { path: '/cats' });

      expect(res.text).toBe('ok');
      expect(calls).toEqual(['hook /cats', 'route']);
    });

    // What Nest's exception filter does with an error, in short
    const answerErrorsWith500 = () =>
      adapter.setErrorHandler(
        (err: any, req: NodeRequest, res: NodeResponse, next: Next) =>
          adapter.reply(res, err?.message ?? String(err), 500),
      );

    it.each([new Error('Hook rejected'), undefined])(
      'should hand a rejected request hook to the error handlers (%s)',
      async error => {
        const port = await startServer();
        adapter.setOnRequestHook(() => {
          const result = Promise.reject(error);
          // Keeps an adapter that drops the rejection from failing the run
          result.catch(() => {});
          return result;
        });
        const route = vi.fn();
        adapter.get('/', route);
        answerErrorsWith500();

        const res = await request(port);

        expect(res.status).toBe(500);
        expect(res.text).toBe(error?.message ?? 'Request hook failed');
        expect(route).not.toHaveBeenCalled();
      },
    );

    it('should hand an error thrown by the request hook to the error handlers', async () => {
      const port = await startServer();
      adapter.setOnRequestHook(() => {
        throw new Error('Synchronous hook failure');
      });
      answerErrorsWith500();

      const res = await request(port);

      expect(res.status).toBe(500);
      expect(res.text).toBe('Synchronous hook failure');
    });

    it('should hand an error passed to done() to the error handlers', async () => {
      const port = await startServer();
      adapter.setOnRequestHook((req, res, done) => done(new Error('denied')));
      const route = vi.fn();
      adapter.get('/', route);
      answerErrorsWith500();

      const res = await request(port);

      expect(res.status).toBe(500);
      expect(res.text).toBe('denied');
      expect(route).not.toHaveBeenCalled();
    });

    it('should route the request once when done() is called twice', async () => {
      const port = await startServer();
      adapter.setOnRequestHook((req, res, done) => {
        done();
        done();
      });
      const route = vi.fn((req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'ok'),
      );
      adapter.get('/', route);

      const res = await request(port);

      expect(res.text).toBe('ok');
      expect(route).toHaveBeenCalledOnce();
    });

    it('should ignore done() once the request hook has failed', async () => {
      const port = await startServer();
      let continueRequest!: () => void;
      adapter.setOnRequestHook((req, res, done) => {
        continueRequest = done;
        return Promise.reject(new Error('Hook rejected'));
      });
      const route = vi.fn();
      adapter.get('/', route);
      answerErrorsWith500();

      const res = await request(port);
      continueRequest();

      expect(res.status).toBe(500);
      expect(route).not.toHaveBeenCalled();
    });

    it.each(['throw', 'reject'])(
      'should log a request hook failure after done(), and keep the response (%s)',
      async failure => {
        const port = await startServer();
        const error = new Error('Late hook failure');
        const logError = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
        adapter.setOnRequestHook((req, res, done) => {
          done();
          if (failure === 'throw') {
            throw error;
          }
          return Promise.reject(error);
        });
        adapter.get('/', async (req: NodeRequest, res: NodeResponse) => {
          await new Promise(resolve => setImmediate(resolve));
          adapter.reply(res, 'ok');
        });
        const errorHandler = vi.fn(
          (err: unknown, req: NodeRequest, res: NodeResponse, next: Next) =>
            adapter.reply(res, 'error', 500),
        );
        adapter.setErrorHandler(errorHandler);

        const res = await request(port);

        expect(res.text).toBe('ok');
        expect(errorHandler).not.toHaveBeenCalled();
        expect(logError).toHaveBeenCalledExactlyOnceWith(error);
      },
    );

    it('should call the hooks with the adapter as "this"', async () => {
      const port = await startServer();
      const receivers: unknown[] = [];
      adapter.setOnRequestHook(function (this: NodeAdapter, req, res, done) {
        receivers.push(this);
        done();
      });
      adapter.setOnResponseHook(function (this: NodeAdapter) {
        receivers.push(this);
      });
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'ok'),
      );

      await request(port);

      await vi.waitFor(() => expect(receivers).toEqual([adapter, adapter]));
    });

    it.each(['throw', 'reject'])(
      'should log a response hook failure (%s)',
      async failure => {
        const port = await startServer();
        const error = new Error('Response hook failed');
        const logError = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
        adapter.setOnResponseHook(() => {
          if (failure === 'throw') {
            throw error;
          }
          const result = Promise.reject(error);
          // Keeps an adapter that drops the rejection from failing the run
          result.catch(() => {});
          return result;
        });
        adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
          adapter.reply(res, 'ok'),
        );

        expect((await request(port)).text).toBe('ok');
        await vi.waitFor(() =>
          expect(logError).toHaveBeenCalledExactlyOnceWith(error),
        );
      },
    );

    it('should call the response hook once the response has been sent', async () => {
      const port = await startServer();
      const onResponse = vi.fn();
      adapter.setOnResponseHook(onResponse);
      adapter.get('/', (req: NodeRequest, res: NodeResponse) =>
        adapter.reply(res, 'ok'),
      );

      await request(port);

      await vi.waitFor(() => expect(onResponse).toHaveBeenCalledOnce());
      const [req, res] = onResponse.mock.calls[0];
      expect(req).toBeInstanceOf(NodeRequest);
      expect(res.writableFinished).toBe(true);
    });
  });

  describe('default final handler', () => {
    let port: number;

    beforeEach(async () => {
      port = await startServer();
    });

    it('should answer an unmatched request with a 404', async () => {
      const res = await request(port, { method: 'POST', path: '/missing?x=1' });

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.text).toBe('Cannot POST /missing');
    });

    it('should echo the path as received, and forbid sniffing and scripts, as Express does', async () => {
      const res = await request(port, {
        path: '/%3Cscript%3Ealert(1)%3C/script%3E',
      });

      expect(res.status).toBe(404);
      expect(res.text).toBe('Cannot GET /%3Cscript%3Ealert(1)%3C/script%3E');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("default-src 'none'");
    });

    it.each([
      ['statusCode', 413],
      ['status', 422],
    ])(
      'should answer an error with the status in its "%s" property',
      async (property, status) => {
        adapter.get('/', () => {
          throw Object.assign(new Error('rejected'), { [property]: status });
        });

        const res = await request(port);

        expect(res.status).toBe(status);
        expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      },
    );

    it('should answer a malformed URL with a 400', async () => {
      adapter.get('/:id', (req: NodeRequest, res: NodeResponse) =>
        res.end('ok'),
      );

      const res = await request(port, { path: '/%E0%A4%A' });

      expect(res.status).toBe(400);
      expect(res.text).toBe('Bad Request');
    });

    it.each([
      ['a plain error', new Error('db password: hunter2')],
      [
        'an error with a non-error status',
        Object.assign(new Error('db password: hunter2'), { statusCode: 302 }),
      ],
    ])(
      'should answer %s with a 500 that does not leak its message, and log it',
      async (_, error) => {
        const logError = vi
          .spyOn((adapter as any).logger, 'error')
          .mockImplementation(() => {});
        adapter.get('/', () => {
          throw error;
        });

        const res = await request(port);

        expect(res.status).toBe(500);
        expect(res.text).not.toContain('hunter2');
        expect(logError).toHaveBeenCalledOnce();
      },
    );

    it('should destroy the connection when an error occurs after the headers were sent', async () => {
      adapter.get('/', (req: NodeRequest, res: NodeResponse, next: Next) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('partial');
        next(new Error('late failure'));
      });

      await expect(request(port)).rejects.toThrow();
    });
  });
});
