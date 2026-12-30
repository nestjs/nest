import { EventEmitter, once } from 'events';
import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  type ReadStream,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import * as http from 'http';
import * as https from 'https';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';
import {
  endWithoutBody,
  NodeRequest,
  NodeResponse,
  ROUTE_ERROR_HANDLER,
} from '../../adapters/node-request.js';

type Handler = (req: NodeRequest, res: NodeResponse) => void;

interface ClientResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const serverClasses = {
  IncomingMessage: NodeRequest,
  ServerResponse: NodeResponse,
} as http.ServerOptions<typeof NodeRequest, typeof NodeResponse>;

const tlsFixtures = new URL(
  '../../../../integration/microservices/src/tcp-tls/',
  import.meta.url,
);

let server: http.Server | https.Server | undefined;
let handlerError: unknown;

async function closeServer() {
  if (!server) {
    return;
  }
  const closing = server;
  server = undefined;
  closing.closeAllConnections();
  await new Promise(resolve => closing.close(resolve));
}

afterEach(async () => {
  handlerError = undefined;
  await closeServer();
});

// A throwing handler resets the connection, and "request()" rethrows its
// error, rather than leaving an uncaught exception and a pending request.
function guard(handler: Handler) {
  return (req: NodeRequest, res: NodeResponse) => {
    try {
      handler(req, res);
    } catch (error) {
      handlerError = error;
      res.destroy();
    }
  };
}

async function start(created: http.Server | https.Server) {
  await closeServer();
  server = created;
  await new Promise<void>(resolve => created.listen(0, '127.0.0.1', resolve));
  return (created.address() as AddressInfo).port;
}

function listen(handler: Handler, options: http.ServerOptions = {}) {
  return start(
    http.createServer({ ...options, ...serverClasses }, guard(handler)),
  );
}

function listenSecurely(handler: Handler) {
  return start(
    https.createServer(
      {
        key: readFileSync(new URL('privkey.pem', tlsFixtures)),
        cert: readFileSync(new URL('ca.cert.pem', tlsFixtures)),
        ...serverClasses,
      } as https.ServerOptions,
      guard(handler) as http.RequestListener,
    ),
  );
}

function send(port: number, options: https.RequestOptions) {
  return new Promise<ClientResponse>((resolve, reject) => {
    const onResponse = (response: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          statusCode: response.statusCode!,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
      response.on('error', reject);
    };
    const requestOptions = {
      host: '127.0.0.1',
      port,
      agent: false,
      ...options,
    };
    const clientRequest =
      options.protocol === 'https:'
        ? https.request(requestOptions, onResponse)
        : http.request(requestOptions, onResponse);
    clientRequest.on('error', reject).end();
  });
}

async function request(port: number, options: https.RequestOptions = {}) {
  let response: ClientResponse | undefined;
  let clientError: unknown;
  try {
    response = await send(port, options);
  } catch (error) {
    clientError = error;
  }
  if (handlerError !== undefined) {
    throw handlerError;
  }
  if (response === undefined) {
    throw clientError;
  }
  return response;
}

async function respond(handler: Handler, options?: http.RequestOptions) {
  return request(await listen(handler), options);
}

/**
 * Sends a request and returns what `read` returned for it on the server.
 */
async function inspect<T>(
  read: (req: NodeRequest, res: NodeResponse) => T,
  options?: http.RequestOptions,
  serverOptions?: http.ServerOptions,
) {
  let result: { value: T } | undefined;
  const port = await listen((req, res) => {
    result = { value: read(req, res) };
    res.end();
  }, serverOptions);
  const response = await request(port, options);
  // Otherwise a test expecting "undefined" would pass without running
  if (!result) {
    throw new Error(`No handler ran (status ${response.statusCode})`);
  }
  return result.value;
}

describe('NodeRequest', () => {
  describe('query', () => {
    it('should parse the query string of the URL', async () => {
      const query = await inspect(req => req.query, {
        path: '/users?name=nest&tag=a&tag=b&greeting=gr%C3%BC%C3%9F+dich',
      });

      expect(query).toEqual({
        name: 'nest',
        tag: ['a', 'b'],
        greeting: 'grüß dich',
      });
    });

    it.each(['/users', '/users?'])(
      'should be an empty object for "%s"',
      async path => {
        expect(await inspect(req => req.query, { path })).toEqual({});
      },
    );

    it('should parse the URL as it is when the query is first read', async () => {
      // Parsing is lazy, so a URL rewritten before the first read is the one
      // that counts
      const query = await inspect(
        req => {
          req.url = '/rewritten?page=2';
          return req.query;
        },
        { path: '/users?page=1' },
      );

      expect(query).toEqual({ page: '2' });
    });

    it('should parse the query string once and keep the parsed object', async () => {
      const [first, second] = await inspect(
        req => {
          const parsed = req.query;
          parsed.added = 'by middleware';
          return [parsed, req.query];
        },
        { path: '/users?page=1' },
      );

      expect(second).toBe(first);
      expect(second).toEqual({ page: '1', added: 'by middleware' });
    });

    it.each([
      { when: 'before', readFirst: false },
      { when: 'after', readFirst: true },
    ])(
      'should let the query be replaced $when it is first read',
      async ({ readFirst }) => {
        const replacement = { page: 3 };
        const query = await inspect(
          req => {
            if (readFirst) {
              void req.query;
            }
            req.query = replacement;
            return req.query;
          },
          { path: '/users?page=1' },
        );

        expect(query).toBe(replacement);
      },
    );
  });

  describe('path', () => {
    it('should be the path the router matches', async () => {
      // Percent-decoded, except for reserved characters such as "%2F"
      expect(await inspect(req => req.path, { path: '/%61dmin?x=1' })).toBe(
        '/admin',
      );
      expect(await inspect(req => req.path, { path: '/files/a%2Fb' })).toBe(
        '/files/a%2Fb',
      );
    });

    it('should be the path of an absolute-form request target', async () => {
      const path = await inspect(req => req.path, {
        path: 'http://example.com/admin?x=1',
      });

      expect(path).toBe('/admin');
    });

    it('should not throw for a malformed URL', async () => {
      const path = await inspect(req => req.path, { path: '/%E0%A4%A?x=1' });

      expect(path).toBe('/%E0%A4%A');
    });

    it.each([
      ['/users/1?page=1&sort=?', '/users/1'],
      ['/users/1', '/users/1'],
      ['/?page=1', '/'],
    ])('should turn "%s" into "%s"', async (url, path) => {
      expect(await inspect(req => req.path, { path: url })).toBe(path);
    });

    it('should follow a rewritten URL', async () => {
      // e.g. relative to a mount path stripped from "url"
      const path = await inspect(
        req => {
          req.url = '/1?page=2';
          return req.path;
        },
        { path: '/users/1?page=2' },
      );

      expect(path).toBe('/1');
    });
  });

  describe('hostname', () => {
    it.each([
      ['example.com', 'example.com'],
      ['example.com:8080', 'example.com'],
      ['[::1]', '[::1]'],
      ['[::1]:3000', '[::1]'],
      ['[2001:db8::1]:8443', '[2001:db8::1]'],
    ])('should read the Host header "%s" as "%s"', async (host, hostname) => {
      expect(await inspect(req => req.hostname, { headers: { host } })).toBe(
        hostname,
      );
    });

    it('should be undefined without a Host header', async () => {
      const hostname = await inspect(
        req => req.hostname,
        { setHost: false },
        { requireHostHeader: false },
      );

      expect(hostname).toBeUndefined();
    });
  });

  describe('ip', () => {
    it('should be the remote address of the socket', async () => {
      expect(await inspect(req => req.ip)).toBe('127.0.0.1');
    });
  });

  describe('protocol and secure', () => {
    it('should be "http" and not secure over plain HTTP', async () => {
      const observed = await inspect(req => [req.protocol, req.secure]);

      expect(observed).toEqual(['http', false]);
    });

    it('should be "https" and secure over TLS', async () => {
      let observed: unknown;
      const port = await listenSecurely((req, res) => {
        observed = [req.protocol, req.secure, req.ip];
        res.end();
      });

      await request(port, { protocol: 'https:', rejectUnauthorized: false });

      expect(observed).toEqual(['https', true, '127.0.0.1']);
    });
  });

  it('should not read hostname, ip or protocol from X-Forwarded-* headers', async () => {
    // They come from the Host header and the socket (as with Express, unless
    // its "trust proxy" setting is enabled)
    const observed = await inspect(
      req => ({ hostname: req.hostname, ip: req.ip, protocol: req.protocol }),
      {
        headers: {
          host: 'example.com',
          'x-forwarded-host': 'proxy.example.com',
          'x-forwarded-for': '203.0.113.7',
          'x-forwarded-proto': 'https',
        },
      },
    );

    expect(observed).toEqual({
      hostname: 'example.com',
      ip: '127.0.0.1',
      protocol: 'http',
    });
  });

  describe('get() and header()', () => {
    it('should prefer a Referrer header to a Referer header, as Express does', async () => {
      const value = await inspect(req => req.get('Referer'), {
        headers: {
          Referer: 'https://a.example/',
          Referrer: 'https://b.example/',
        },
      });

      expect(value).toBe('https://b.example/');
    });

    it.each(['Content-Type', 'content-type', 'CONTENT-TYPE'])(
      'should read a header case-insensitively as "%s"',
      async name => {
        const values = await inspect(req => [req.get(name), req.header(name)], {
          headers: { 'Content-Type': 'application/json' },
        });

        expect(values).toEqual(['application/json', 'application/json']);
      },
    );

    it('should return undefined for a header that was not sent', async () => {
      const values = await inspect(req => [
        req.get('X-Missing'),
        req.header('X-Missing'),
      ]);

      expect(values).toStrictEqual([undefined, undefined]);
    });

    it.each(['Referer', 'referrer', 'REFERRER'])(
      'should read the Referer header as "%s"',
      async name => {
        const values = await inspect(req => [req.get(name), req.header(name)], {
          headers: { Referer: 'https://nestjs.com/' },
        });

        expect(values).toEqual(['https://nestjs.com/', 'https://nestjs.com/']);
      },
    );

    it('should read a Referrer header as "Referer"', async () => {
      const value = await inspect(req => req.get('Referer'), {
        headers: { Referrer: 'https://nestjs.com/' },
      });

      expect(value).toBe('https://nestjs.com/');
    });
  });

  describe('body', () => {
    it('should be present and undefined until a parser sets it', async () => {
      // Express libraries check "'body' in req"
      const [hasBody, body] = await inspect(req => ['body' in req, req.body]);

      expect(hasBody).toBe(true);
      expect(body).toBeUndefined();
    });

    it('should keep a body to the request it was set on', async () => {
      const bodies: unknown[] = [];
      const port = await listen((req, res) => {
        bodies.push(req.body);
        req.body = { parsed: true };
        res.end();
      });

      await request(port);
      await request(port);

      expect(bodies).toStrictEqual([undefined, undefined]);
    });
  });

  describe('app', () => {
    it("should report 'trust proxy' as false and other settings as undefined", async () => {
      const value = await inspect(req => [
        req.app.get('trust proxy'),
        req.app.get('env'),
      ]);

      expect(value).toEqual([false, undefined]);
    });
  });

  describe('is()', () => {
    const withBody = (contentType: string) => ({
      headers: { 'content-type': contentType, 'content-length': '0' },
    });

    it.each([
      ['application/json', ['json'], 'json'],
      ['application/json; charset=utf-8', ['html', 'json'], 'json'],
      ['text/html', ['text/*'], 'text/html'],
      ['application/vnd.api+json', ['+json'], 'application/vnd.api+json'],
      ['application/json', ['text', 'html'], false],
    ])('should match %s against %j', async (contentType, types, expected) => {
      const value = await inspect(
        req => req.is(...types),
        withBody(contentType),
      );

      expect(value).toBe(expected);
    });

    it('should take the types as an array too', async () => {
      const value = await inspect(
        req => req.is(['html', 'json']),
        withBody('application/json'),
      );

      expect(value).toBe('json');
    });

    it('should return the media type when called without types', async () => {
      const value = await inspect(
        req => req.is(),
        withBody('application/json; charset=utf-8'),
      );

      expect(value).toBe('application/json');
    });

    it('should return null when the request has no body', async () => {
      const value = await inspect(req => req.is('json'), {
        headers: { 'content-type': 'application/json' },
      });

      expect(value).toBeNull();
    });
  });
});

describe('NodeResponse', () => {
  describe('locals', () => {
    it('should be an empty object without a prototype', async () => {
      const [locals, prototype] = await inspect((req, res) => [
        { ...res.locals },
        Object.getPrototypeOf(res.locals),
      ]);

      expect(locals).toEqual({});
      expect(prototype).toBeNull();
    });

    it('should keep values set by one middleware for the next', async () => {
      const value = await inspect((req, res) => {
        res.locals.user = 'nest';
        return res.locals.user;
      });

      expect(value).toBe('nest');
    });

    it('should not be shared between responses', async () => {
      const seen: unknown[] = [];
      const port = await listen((req, res) => {
        seen.push(res.locals.count);
        res.locals.count = 1;
        res.end();
      });

      await request(port);
      await request(port);

      expect(seen).toStrictEqual([undefined, undefined]);
    });

    it('should be replaceable', async () => {
      const value = await inspect((req, res) => {
        res.locals = { replaced: true };
        return res.locals;
      });

      expect(value).toEqual({ replaced: true });
    });
  });

  describe('append()', () => {
    it('should create, extend and combine header values', async () => {
      const response = await respond((req, res) => {
        res.append('Link', '<a>');
        res.append('Link', ['<b>', '<c>']);
        res.append('X-New', 'v');
        res.end();
      });

      expect(response.headers.link).toBe('<a>, <b>, <c>');
      expect(response.headers['x-new']).toBe('v');
    });

    it('should return the response', async () => {
      expect(await inspect((req, res) => res.append('X-A', '1') === res)).toBe(
        true,
      );
    });
  });

  describe('cookie()', () => {
    const setCookie = async (handler: Handler) =>
      (await respond(handler)).headers['set-cookie'];

    it('should send an encoded value with Path=/ by default', async () => {
      expect(
        await setCookie((req, res) => res.cookie('a', 'b c;d').end()),
      ).toEqual(['a=b%20c%3Bd; Path=/']);
    });

    it('should send objects as "j:" followed by JSON', async () => {
      expect(
        await setCookie((req, res) => res.cookie('obj', { x: 1 }).end()),
      ).toEqual(['obj=j%3A%7B%22x%22%3A1%7D; Path=/']);
    });

    it('should take maxAge in milliseconds', async () => {
      const [cookie] = (await setCookie((req, res) =>
        res.cookie('m', '1', { maxAge: 900_000 }).end(),
      ))!;
      const expires = Date.parse(/Expires=([^;]+)/.exec(cookie)![1]);

      expect(cookie).toMatch(/^m=1; Max-Age=900; Path=\/; Expires=/);
      expect(expires - Date.now()).toBeGreaterThan(890_000);
      expect(expires - Date.now()).toBeLessThanOrEqual(900_000);
    });

    it('should send the other attributes', async () => {
      expect(
        await setCookie((req, res) =>
          res
            .cookie('a', '1', {
              domain: 'example.com',
              path: '/app',
              httpOnly: true,
              secure: true,
              sameSite: 'lax',
            })
            .end(),
        ),
      ).toEqual([
        'a=1; Domain=example.com; Path=/app; HttpOnly; Secure; SameSite=Lax',
      ]);
    });

    it('should sign with the secret cookie-parser sets on req.secret', async () => {
      expect(
        await setCookie((req, res) => {
          (req as NodeRequest & { secret: string }).secret = 's3cret';
          res.cookie('s', 'v', { signed: true }).end();
        }),
      ).toEqual([
        's=s%3Av.%2Fv6ti1yRAV%2FJ%2BL7wdAEpVP2Y3sYEBAHNL56YKxgerBI; Path=/',
      ]);
    });

    it('should throw when asked to sign without a secret', async () => {
      const message = await inspect((req, res) => {
        try {
          res.cookie('s', 'v', { signed: true });
        } catch (error) {
          return (error as Error).message;
        }
      });

      expect(message).toBe(
        'cookieParser("secret") required for signed cookies',
      );
    });

    it('should keep the cookies set earlier', async () => {
      expect(
        await setCookie((req, res) => {
          res.setHeader('Set-Cookie', 'pre=1');
          res.cookie('a', '1').cookie('b', '2').end();
        }),
      ).toEqual(['pre=1', 'a=1; Path=/', 'b=2; Path=/']);
    });
  });

  describe('clearCookie()', () => {
    it('should expire the cookie, ignoring maxAge', async () => {
      const response = await respond((req, res) =>
        res
          .clearCookie('a')
          .clearCookie('b', { path: '/x', domain: 'example.com', maxAge: 5000 })
          .end(),
      );

      expect(response.headers['set-cookie']).toEqual([
        'a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        'b=; Domain=example.com; Path=/x; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      ]);
    });
  });

  describe('sendFile()', () => {
    let dir: string;
    const text = 'hello from a file';

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'nest-send-file-'));
      mkdirSync(join(dir, 'sub'));
      writeFileSync(join(dir, 'a.txt'), text);
      writeFileSync(join(dir, '.secret'), 'secret');
      // More than the response buffers and the file stream reads at once
      writeFileSync(join(dir, 'large.bin'), Buffer.alloc(256 * 1024));
      const date = new Date('2026-01-01T00:00:00Z');
      utimesSync(join(dir, 'a.txt'), date, date);
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('should stream the file with its type, length, dates and ETag', async () => {
      const response = await respond((req, res) =>
        res.sendFile(join(dir, 'a.txt')),
      );

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe(
        'text/plain; charset=utf-8',
      );
      expect(response.headers['content-length']).toBe(String(text.length));
      expect(response.headers['accept-ranges']).toBe('bytes');
      expect(response.headers['cache-control']).toBe('public, max-age=0');
      expect(response.headers['last-modified']).toBe(
        'Thu, 01 Jan 2026 00:00:00 GMT',
      );
      expect(response.headers.etag).toMatch(/^W\/"/);
      expect(response.body.toString()).toBe(text);
    });

    it('should resolve a relative path against the root option', async () => {
      const response = await respond((req, res) =>
        res.sendFile('a.txt', { root: dir }),
      );

      expect(response.body.toString()).toBe(text);
    });

    it('should send no body in answer to HEAD', async () => {
      const response = await respond(
        (req, res) => res.sendFile(join(dir, 'a.txt')),
        { method: 'HEAD' },
      );

      expect(response.headers['content-length']).toBe(String(text.length));
      expect(response.body).toHaveLength(0);
    });

    it('should answer a range request with 206', async () => {
      const response = await respond(
        (req, res) => res.sendFile(join(dir, 'a.txt')),
        { headers: { range: 'bytes=0-4' } },
      );

      expect(response.statusCode).toBe(206);
      expect(response.headers['content-range']).toBe(
        `bytes 0-4/${text.length}`,
      );
      expect(response.body.toString()).toBe('hello');
    });

    it('should answer a request for a fresh copy with 304', async () => {
      const port = await listen((req, res) => res.sendFile(join(dir, 'a.txt')));
      const { etag } = (await request(port)).headers;

      const response = await request(port, {
        headers: { 'if-none-match': etag },
      });

      expect(response.statusCode).toBe(304);
      expect(response.body).toHaveLength(0);
    });

    it('should set the headers and max-age options, and leave out the ETag with etag: false', async () => {
      const response = await respond((req, res) =>
        res.sendFile(join(dir, 'a.txt'), {
          headers: { 'X-Custom': 'yes' },
          maxAge: 60_000,
          etag: false,
        }),
      );

      expect(response.headers['x-custom']).toBe('yes');
      expect(response.headers['cache-control']).toBe('public, max-age=60');
      expect(response.headers.etag).toBeUndefined();
    });

    it.each([
      ['a relative path without root', 'a.txt', /absolute or specify root/],
      ['an empty path', '', /path argument is required/],
      ['a path that is not a string', 42, /path must be a string/],
    ])('should throw for %s', async (_, path, message) => {
      const error = await inspect((req, res) => {
        try {
          res.sendFile(path as any);
        } catch (err) {
          return err;
        }
      });

      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toMatch(message);
    });

    // They are set once the file is found, where a throw would be uncaught
    it.each([
      [
        'a value outside Latin-1',
        { 'X-Name': '报告.json' },
        'ERR_INVALID_CHAR',
      ],
      ['a line break in a value', { 'X-Name': 'a\r\nb' }, 'ERR_INVALID_CHAR'],
      ['no value', { 'X-Name': undefined }, 'ERR_HTTP_INVALID_HEADER_VALUE'],
      ['an invalid name', { 'X Name': 'a' }, 'ERR_INVALID_HTTP_TOKEN'],
    ])('should throw for headers with %s', async (_, headers, code) => {
      const error = await inspect((req, res) => {
        try {
          res.sendFile(join(dir, 'a.txt'), { headers: headers as any });
        } catch (err) {
          return err;
        }
      });

      expect(error).toBeInstanceOf(TypeError);
      expect((error as any).code).toBe(code);
    });

    it('should set the headers as they were checked', async () => {
      const response = await respond((req, res) => {
        const headers: Record<string, string> = { 'X-Name': 'report.json' };
        res.sendFile(join(dir, 'a.txt'), { headers });
        headers['X-Name'] = '报告.json';
        headers['X-Other'] = 'a\r\nb';
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['x-name']).toBe('report.json');
      expect(response.headers['x-other']).toBeUndefined();
    });

    it('should call the callback once the file is sent, and with the error when it is missing', async () => {
      const outcomes: unknown[] = [];
      const port = await listen((req, res) => {
        res.sendFile(join(dir, req.url!.slice(1)), err => {
          outcomes.push(err ? (err as any).status : 'sent');
          if (err) {
            res.statusCode = 410;
            res.end('gone');
          }
        });
      });

      const sent = await request(port, { path: '/a.txt' });
      const missing = await request(port, { path: '/nope.txt' });

      expect(sent.body.toString()).toBe(text);
      expect(missing.statusCode).toBe(410);
      expect(outcomes).toEqual(['sent', 404]);
    });

    it('should destroy the file stream when the connection of a pipelined request closes', async () => {
      // A response queued behind an unread one on the same connection: it
      // has no socket of its own, and may never be closed itself
      const connection = Object.assign(new EventEmitter(), {
        destroyed: false,
      });
      const req = new NodeRequest(connection as any);
      req.method = 'GET';
      req.url = '/large.bin';
      const res = new NodeResponse(req);
      const piped = once(res, 'pipe') as Promise<[ReadStream]>;

      res.sendFile(join(dir, 'large.bin'));
      const [file] = await piped;
      await new Promise(resolve => setImmediate(resolve));
      expect(file.destroyed).toBe(false);
      connection.emit('close');

      await vi.waitFor(() => expect(file.destroyed).toBe(true));
      expect(file.readableEnded).toBe(false);
    });

    it('should take the callback as the second argument', async () => {
      let called = false;
      await respond((req, res) =>
        res.sendFile(join(dir, 'a.txt'), () => {
          called = true;
        }),
      );

      expect(called).toBe(true);
    });

    it.each([
      ['a missing file', 'nope.txt'],
      ['a directory', 'sub'],
      ['a dotfile', '.secret'],
    ])(
      'should answer %s with 404 when there is no callback nor adapter',
      async (_, name) => {
        const response = await respond((req, res) =>
          res.sendFile(join(dir, name)),
        );

        expect(response.statusCode).toBe(404);
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.body.toString()).toBe('Not Found');
      },
    );

    it("should hand an error to the server's error handler when there is no callback", async () => {
      const errors: any[] = [];
      const port = await listen((req, res) =>
        res.sendFile(join(dir, 'nope.txt')),
      );
      (server as any)[ROUTE_ERROR_HANDLER] = (
        err: any,
        req: NodeRequest,
        res: NodeResponse,
      ) => {
        errors.push(err);
        res.statusCode = 499;
        res.end('handled');
      };

      const response = await request(port);

      expect(response.statusCode).toBe(499);
      expect(errors).toHaveLength(1);
      expect(errors[0].status).toBe(404);
    });

    describe('with a callback that fails once sendFile() returned', () => {
      const handleWith = (errors: unknown[]) => {
        (server as any)[ROUTE_ERROR_HANDLER] = (
          err: unknown,
          req: NodeRequest,
          res: NodeResponse,
        ) => {
          errors.push(err);
          res.statusCode = 499;
          res.end('handled');
        };
      };

      it.each([
        [
          'throws',
          (error: unknown) => () => {
            throw error;
          },
        ],
        ['rejects with', (error: unknown) => () => Promise.reject(error)],
      ])(
        "should hand what the callback %s to the server's error handler",
        async (_, callbackFor) => {
          const thrown = new Error('from the callback');
          const errors: unknown[] = [];
          const port = await listen((req, res) =>
            res.sendFile(join(dir, 'nope.txt'), callbackFor(thrown)),
          );
          handleWith(errors);

          const response = await request(port);

          expect(response.statusCode).toBe(499);
          expect(errors).toEqual([thrown]);
        },
      );

      it.each([undefined, null, 'route', 'router'])(
        'should hand %s thrown by the callback over as an error',
        async thrown => {
          const errors: unknown[] = [];
          const port = await listen((req, res) =>
            res.sendFile(join(dir, 'nope.txt'), () => {
              throw thrown;
            }),
          );
          handleWith(errors);

          const response = await request(port);

          expect(response.statusCode).toBe(499);
          expect(errors).toHaveLength(1);
          expect(errors[0]).toBeInstanceOf(Error);
        },
      );

      it('should leave what the callback throws before sendFile() returned to the caller', async () => {
        const thrown = new Error('from the callback');
        const errors: unknown[] = [];
        // A dotfile is refused at once, a missing file after a fs.stat()
        const port = await listen((req, res) =>
          res.sendFile(join(dir, '.secret'), () => {
            throw thrown;
          }),
        );
        handleWith(errors);

        await expect(request(port)).rejects.toBe(thrown);
        expect(errors).toEqual([]);
      });

      it('should answer with 500 when there is no adapter', async () => {
        const response = await respond((req, res) =>
          res.sendFile(join(dir, 'nope.txt'), () => {
            throw new Error('from the callback');
          }),
        );

        expect(response.statusCode).toBe(500);
        expect(response.body.toString()).toBe('Internal Server Error');
      });
    });
  });

  describe('redirect()', () => {
    const target = '/a b?x=ü&y=<1>';
    const encoded = '/a%20b?x=%C3%BC&y=%3C1%3E';

    it('should redirect with a 302 and an encoded Location by default', async () => {
      const response = await respond((req, res) => res.redirect(target));

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(encoded);
      expect(response.headers.vary).toBe('Accept');
      expect(response.headers['content-type']).toBe(
        'text/plain; charset=utf-8',
      );
      expect(response.body.toString()).toBe(`Found. Redirecting to ${encoded}`);
    });

    it.each([['301'], ['//evil.example'], [301.5]])(
      'should throw, as Express does, for the status code %j',
      async statusCode => {
        // A status code that is not a number used to be taken as the URL
        const result = await inspect((req, res) => {
          try {
            res.redirect(statusCode as any, target);
          } catch (err) {
            return { err, location: res.getHeader('location') };
          }
          return { err: undefined, location: res.getHeader('location') };
        });

        expect(result.err).toBeInstanceOf(TypeError);
        expect(result.location).toBeUndefined();
      },
    );

    it('should take the status code first', async () => {
      const response = await respond((req, res) => res.redirect(301, target));

      expect(response.statusCode).toBe(301);
      expect(response.body.toString()).toBe(
        `Moved Permanently. Redirecting to ${encoded}`,
      );
    });

    it('should send escaped HTML to clients that prefer it', async () => {
      const response = await respond((req, res) => res.redirect(target), {
        headers: {
          accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });

      expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(response.body.toString()).toBe(
        '<!DOCTYPE html><head><title>Found</title></head>' +
          '<body><p>Found. Redirecting to /a%20b?x=%C3%BC&amp;y=%3C1%3E</p></body>',
      );
    });

    it.each([
      ['*/*', 'text/plain'],
      ['text/plain;q=0.5, text/html', 'text/html'],
      ['text/html;q=0.5, text/plain;q=0.5', 'text/html'],
      ['text/plain;q=0.5, text/plain;q=0.9, text/html;q=0.7', 'text/plain'],
      ['application/json, text/*;q=0.2', 'text/plain'],
    ])('should negotiate "%s" to %s', async (accept, type) => {
      const response = await respond((req, res) => res.redirect(target), {
        headers: { accept },
      });

      expect(response.headers['content-type']).toBe(`${type}; charset=utf-8`);
    });

    it('should send an empty body to clients that accept neither type', async () => {
      const response = await respond((req, res) => res.redirect(target), {
        headers: { accept: 'application/json' },
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(encoded);
      expect(response.headers['content-type']).toBeUndefined();
      expect(response.headers['content-length']).toBe('0');
      expect(response.body).toHaveLength(0);
    });

    it('should send no body in answer to a HEAD request', async () => {
      const response = await respond((req, res) => res.redirect(target), {
        method: 'HEAD',
      });

      expect(response.headers.location).toBe(encoded);
      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength(`Found. Redirecting to ${encoded}`)),
      );
      expect(response.body).toHaveLength(0);
    });

    it('should leave out the Content-Length when the Transfer-Encoding is set', async () => {
      const response = await respond((req, res) => {
        res.setHeader('Transfer-Encoding', 'chunked');
        res.redirect(target);
      });

      expect(response.headers['transfer-encoding']).toBe('chunked');
      expect(response.headers['content-length']).toBeUndefined();
      expect(response.body.toString()).toBe(`Found. Redirecting to ${encoded}`);
    });

    it('should leave out the Content-Length of an empty body too', async () => {
      const response = await respond(
        (req, res) => {
          res.setHeader('Transfer-Encoding', 'chunked');
          res.redirect(target);
        },
        { headers: { accept: 'application/json' } },
      );

      expect(response.headers['transfer-encoding']).toBe('chunked');
      expect(response.headers['content-length']).toBeUndefined();
      expect(response.body).toHaveLength(0);
    });

    it.each([
      ['Origin', 'Origin, Accept'],
      ['accept', 'accept'],
      ['*', '*'],
    ])('should add Accept to a Vary of "%s"', async (vary, expected) => {
      const response = await respond((req, res) => {
        res.setHeader('Vary', vary);
        res.redirect(target);
      });

      expect(response.headers.vary).toBe(expected);
    });
  });

  describe('status()', () => {
    it('should set the status code and return the response', async () => {
      let chained = false;
      const response = await respond((req, res) => {
        chained = res.status(201) === res;
        res.end();
      });

      expect(chained).toBe(true);
      expect(response.statusCode).toBe(201);
    });
  });

  describe('send()', () => {
    it('should leave out the Content-Length when the Transfer-Encoding is set', async () => {
      const response = await respond((req, res) => {
        res.setHeader('Transfer-Encoding', 'chunked');
        res.send('x');
      });

      expect(response.headers['transfer-encoding']).toBe('chunked');
      expect(response.headers['content-length']).toBeUndefined();
      expect(response.body.toString()).toBe('x');
    });

    it('should send the Content-Length in answer to a HEAD request', async () => {
      const response = await respond((req, res) => res.send('héllo'), {
        method: 'HEAD',
      });

      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength('héllo')),
      );
      expect(response.body).toHaveLength(0);
    });

    it('should send a string as UTF-8 text, with its length in bytes', async () => {
      const text = 'Grüß Gott, Nest!';
      const response = await respond((req, res) => res.send(text));

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe(
        'text/plain; charset=utf-8',
      );
      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength(text)),
      );
      expect(response.body.toString()).toBe(text);
    });

    it.each([
      { kind: 'an object', body: { id: 1, name: 'Grüß' } },
      { kind: 'an array', body: [1, 'two'] },
    ])('should send $kind as JSON', async ({ body }) => {
      const json = JSON.stringify(body);
      const response = await respond((req, res) => res.send(body));

      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength(json)),
      );
      expect(response.body.toString()).toBe(json);
    });

    it.each([
      { kind: 'a Buffer', body: Buffer.from([0, 1, 2, 255]) },
      { kind: 'a Uint8Array', body: new Uint8Array([0, 1, 2, 255]) },
      {
        kind: 'another typed array',
        body: new Uint16Array(new Uint8Array([0, 1, 2, 255]).buffer),
      },
      {
        kind: 'a DataView',
        body: new DataView(new Uint8Array([9, 0, 1, 2, 255, 9]).buffer, 1, 4),
      },
      {
        kind: 'an ArrayBuffer',
        body: new Uint8Array([0, 1, 2, 255]).buffer,
      },
    ])('should send $kind as binary', async ({ body }) => {
      const response = await respond((req, res) => res.send(body));

      expect(response.headers['content-type']).toBe('application/octet-stream');
      expect(response.headers['content-length']).toBe('4');
      expect([...response.body]).toEqual([0, 1, 2, 255]);
    });

    describe('with a stream', () => {
      let dir: string;

      beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'nest-send-stream-'));
      });

      afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
      });

      it('should pipe it as binary, rather than send it as JSON', async () => {
        const response = await respond((req, res) =>
          res.send(Readable.from(['a,b\n', '1,2\n'])),
        );

        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toBe(
          'application/octet-stream',
        );
        expect(response.headers['transfer-encoding']).toBe('chunked');
        expect(response.body.toString()).toBe('a,b\n1,2\n');
      });

      it('should keep the Content-Type set before', async () => {
        const response = await respond((req, res) => {
          res.setHeader('Content-Type', 'text/csv');
          res.send(Readable.from(['a,b\n']));
        });

        expect(response.headers['content-type']).toBe('text/csv');
        expect(response.body.toString()).toBe('a,b\n');
      });

      it('should send a file stream and close it', async () => {
        const path = join(dir, 'a.txt');
        writeFileSync(path, 'hello');
        let stream!: ReadStream;

        const response = await respond((req, res) => {
          stream = createReadStream(path);
          res.send(stream);
        });

        expect(response.body.toString()).toBe('hello');
        if (!stream.closed) {
          await once(stream, 'close');
        }
        expect(stream.closed).toBe(true);
      });

      it('should answer with a 500 when the stream fails before sending anything', async () => {
        const response = await respond((req, res) => {
          res.setHeader('Content-Length', '5');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Disposition', 'attachment');
          res.setHeader('Cache-Control', 'no-store');
          res.send(createReadStream(join(dir, 'missing.txt')));
        });

        expect(response.statusCode).toBe(500);
        expect(response.headers['content-encoding']).toBeUndefined();
        expect(response.headers['content-disposition']).toBeUndefined();
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['content-type']).toBe(
          'text/plain; charset=utf-8',
        );
        expect(response.body.toString()).toBe('Internal Server Error');
      });

      it('should answer with a 500 when the stream failed before send()', async () => {
        const source = new PassThrough();
        // Attached by the caller, so that the error doesn't crash the process
        source.on('error', () => {});
        const closed = new Promise(resolve => source.once('close', resolve));
        source.destroy(new Error('open failed'));
        await closed;

        const response = await respond((req, res) => {
          res.setHeader('Content-Length', '5');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Disposition', 'attachment');
          res.setHeader('Cache-Control', 'no-store');
          res.send(source);
        });

        expect(response.statusCode).toBe(500);
        expect(response.headers['content-encoding']).toBeUndefined();
        expect(response.headers['content-disposition']).toBeUndefined();
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body.toString()).toBe('Internal Server Error');
      });

      for (const method of ['GET', 'HEAD']) {
        it(`should answer ${method} with a 500 when the stream closes without ending`, async () => {
          const response = await respond(
            (req, res) => {
              const source = new PassThrough();
              res.setHeader('Content-Length', '5');
              res.send(source);
              source.destroy();
            },
            { method, signal: AbortSignal.timeout(2000) },
          );

          expect(response.statusCode).toBe(500);
          expect(response.body.toString()).toBe(
            method === 'HEAD' ? '' : 'Internal Server Error',
          );
        });
      }

      it('should send a stream that emits "close" before its data is read', async () => {
        const response = await respond((req, res) => {
          const source = new Readable({ read() {} });
          res.send(source);
          source.push('hello');
          source.push(null);
          source.emit('close');
        });

        expect(response.statusCode).toBe(200);
        expect(response.body.toString()).toBe('hello');
      });

      it('should abort a partial response when the stream closes without ending', async () => {
        const sending = respond(
          (req, res) => {
            const source = new PassThrough();
            res.send(source);
            source.write('partial');
            setImmediate(() => source.destroy());
          },
          { signal: AbortSignal.timeout(2000) },
        );

        await expect(sending).rejects.toMatchObject({ code: 'ECONNRESET' });
      });

      it('should answer with a 500 when the stream was destroyed before send()', async () => {
        const source = new PassThrough();
        source.write('partial');
        source.destroy();
        await once(source, 'close');

        const response = await respond((req, res) => res.send(source));

        expect(response.statusCode).toBe(500);
        expect(response.body.toString()).toBe('Internal Server Error');
      });

      it('should send an empty body for a stream that has already ended', async () => {
        const source = Readable.from([]);
        source.resume();
        await once(source, 'end');

        const response = await respond((req, res) => res.send(source));

        expect(response.statusCode).toBe(200);
        expect(response.body.toString()).toBe('');
      });

      it('should abort the response when the stream fails midway', async () => {
        const source = new PassThrough();
        let response!: NodeResponse;

        const sending = respond((req, res) => {
          response = res;
          res.send(source);
          source.write('partial');
          setImmediate(() => source.destroy(new Error('read failed')));
        });

        await expect(sending).rejects.toThrow();
        expect(response.destroyed).toBe(true);
        expect(response.writableFinished).toBe(false);
      });

      it('should answer with a 500 for a chunk that is neither a string nor bytes', async () => {
        const response = await respond((req, res) =>
          res.send(Readable.from([{ id: 1 }])),
        );

        expect(response.statusCode).toBe(500);
        expect(response.body.toString()).toBe('Internal Server Error');
      });

      it('should not read the stream in answer to a HEAD request', async () => {
        const source = new PassThrough();
        source.write('hello');

        const response = await respond((req, res) => res.send(source), {
          method: 'HEAD',
        });

        expect(response.statusCode).toBe(200);
        expect(response.body).toHaveLength(0);
        if (!source.destroyed) {
          await once(source, 'close');
        }
        expect(source.destroyed).toBe(true);
      });

      it('should answer a HEAD request with a 500 when the stream fails to open', async () => {
        const response = await respond(
          (req, res) => res.send(createReadStream(join(dir, 'missing.txt'))),
          { method: 'HEAD' },
        );

        expect(response.statusCode).toBe(500);
      });

      it.each([204, 304])(
        'should destroy the stream of a %i response',
        async status => {
          const source = new PassThrough();

          const response = await respond((req, res) => {
            res.statusCode = status;
            res.send(source);
          });

          expect(response.statusCode).toBe(status);
          expect(source.destroyed).toBe(true);
        },
      );

      it.each([204, 205, 304])(
        'should ignore the error of a stream that fails to open for a %i response',
        async status => {
          let source!: ReadStream;

          const response = await respond((req, res) => {
            source = createReadStream(join(dir, 'missing.txt'));
            res.statusCode = status;
            res.send(source);
          });

          expect(response.statusCode).toBe(status);
          if (!source.closed) {
            await new Promise(resolve => source.once('close', resolve));
          }
          expect(source.errored).toMatchObject({ code: 'ENOENT' });
        },
      );

      it('should answer with a 500 when the stream fails right before send()', async () => {
        const source = new PassThrough();

        const response = await respond((req, res) => {
          // Its 'error' is still to be emitted when send() returns
          source.destroy(new Error('open failed'));
          res.send(source);
        });

        expect(response.statusCode).toBe(500);
        if (!source.closed) {
          await new Promise(resolve => source.once('close', resolve));
        }
        expect(source.errored).toMatchObject({ message: 'open failed' });
      });

      it('should close and listen to the stream when the response was sent already', async () => {
        let source!: ReadStream;
        let error: unknown;

        const response = await respond((req, res) => {
          res.end('sent');
          source = createReadStream(join(dir, 'missing.txt'));
          try {
            res.send(source);
          } catch (err) {
            error = err;
          }
        });

        expect(response.body.toString()).toBe('sent');
        expect(error).toMatchObject({ code: 'ERR_HTTP_HEADERS_SENT' });
        if (!source.closed) {
          await new Promise(resolve => source.once('close', resolve));
        }
        expect(source.destroyed).toBe(true);
      });

      it('should close a stream that opens when the response was sent already', async () => {
        const path = join(dir, 'sent.txt');
        writeFileSync(path, 'hello');
        let source!: ReadStream;

        await respond((req, res) => {
          res.end('sent');
          source = createReadStream(path);
          expect(() => res.send(source)).toThrow();
        });

        if (!source.closed) {
          await new Promise(resolve => source.once('close', resolve));
        }
        expect(source.readableEnded).toBe(false);
        expect(source.destroyed).toBe(true);
      });

      it('should destroy the stream when the client disconnects', async () => {
        const source = new PassThrough();
        const port = await listen((req, res) => {
          res.send(source);
          source.write('first');
        });

        await new Promise<void>(resolve => {
          const clientRequest = http.get(
            { host: '127.0.0.1', port, agent: false },
            response => {
              response.once('data', () => {
                clientRequest.destroy();
                resolve();
              });
            },
          );
          clientRequest.on('error', () => {});
        });
        if (!source.destroyed) {
          await once(source, 'close');
        }

        expect(source.destroyed).toBe(true);
      });
    });

    it.each([
      { kind: 'a number', body: 42, text: '42' },
      { kind: 'a boolean', body: true, text: 'true' },
    ])(
      'should send $kind as JSON, as Express 5 does',
      async ({ body, text }) => {
        const response = await respond((req, res) => res.send(body));

        expect(response.headers['content-type']).toBe(
          'application/json; charset=utf-8',
        );
        expect(response.body.toString()).toBe(text);
      },
    );

    it.each([
      {
        kind: 'a string',
        body: '<p>Hello</p>',
        type: 'text/html',
        sent: 'text/html; charset=utf-8',
      },
      {
        kind: 'an object',
        body: { title: 'Oops' },
        type: 'application/problem+json',
        sent: 'application/problem+json',
      },
      {
        kind: 'a Buffer',
        body: Buffer.from('GIF89a'),
        type: 'image/gif',
        sent: 'image/gif',
      },
    ])(
      'should keep a Content-Type set earlier for $kind',
      async ({ body, type, sent }) => {
        const response = await respond((req, res) =>
          res.set('Content-Type', type).send(body),
        );

        expect(response.headers['content-type']).toBe(sent);
      },
    );

    it.each([
      ['text/html', 'text/html; charset=utf-8'],
      ['application/json', 'application/json; charset=utf-8'],
      ['text/plain; charset=latin1', 'text/plain; charset=latin1'],
      ['text/html; Charset=latin1', 'text/html; Charset=latin1'],
      ['application/vnd.api+json', 'application/vnd.api+json'],
      ['unknown', 'unknown'],
      ['html', 'html'],
    ])(
      'should send a string with the charset of a Content-Type "%s" set through setHeader()',
      async (type, sent) => {
        const response = await respond((req, res) => {
          res.setHeader('Content-Type', type);
          res.send('zażółć');
        });

        expect(response.headers['content-type']).toBe(sent);
        expect(response.body.toString()).toBe('zażółć');
      },
    );

    it.each(['send', 'json'] as const)(
      'should send an object through %s() with the charset of a Content-Type set through setHeader()',
      async method => {
        const response = await respond((req, res) => {
          res.setHeader('Content-Type', 'application/json');
          res[method]({ name: 'Grüß' });
        });

        expect(response.headers['content-type']).toBe(
          'application/json; charset=utf-8',
        );
        expect(response.body.toString()).toBe('{"name":"Grüß"}');
      },
    );

    it('should send a Buffer with a Content-Type set through setHeader() as it is', async () => {
      const response = await respond((req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.send(Buffer.from('<p>Hi</p>'));
      });

      expect(response.headers['content-type']).toBe('text/html');
      expect(response.body.toString()).toBe('<p>Hi</p>');
    });

    it.each([undefined, null])(
      'should end the response without a body for %s',
      async body => {
        const response = await respond((req, res) => res.send(body));

        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toBeUndefined();
        expect(response.body).toHaveLength(0);
      },
    );
  });

  describe('json()', () => {
    it('should leave out the Content-Length when the Transfer-Encoding is set', async () => {
      const response = await respond((req, res) => {
        res.setHeader('Transfer-Encoding', 'chunked');
        res.json({});
      });

      expect(response.headers['transfer-encoding']).toBe('chunked');
      expect(response.headers['content-length']).toBeUndefined();
      expect(response.body.toString()).toBe('{}');
    });

    it('should set no Content-Type when the body cannot be serialized', async () => {
      const contentType = await inspect((req, res) => {
        expect(() => res.json(1n)).toThrow(TypeError);
        return res.getHeader('Content-Type') ?? null;
      });

      expect(contentType).toBeNull();
    });

    it('should send the Content-Length in answer to a HEAD request', async () => {
      const body = { name: 'nést' };
      const response = await respond((req, res) => res.json(body), {
        method: 'HEAD',
      });

      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength(JSON.stringify(body))),
      );
      expect(response.body).toHaveLength(0);
    });

    it.each([
      { kind: 'an object', body: { name: 'Grüß' } },
      { kind: 'a string', body: 'Nest' },
      { kind: 'null', body: null },
    ])('should send $kind as JSON', async ({ body }) => {
      const json = JSON.stringify(body);
      const response = await respond((req, res) => res.json(body));

      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength(json)),
      );
      expect(response.body.toString()).toBe(json);
    });

    it('should keep a Content-Type set earlier', async () => {
      const response = await respond((req, res) =>
        res.set('Content-Type', 'application/vnd.api+json').json({ data: [] }),
      );

      expect(response.headers['content-type']).toBe('application/vnd.api+json');
      expect(response.body.toString()).toBe('{"data":[]}');
    });

    it('should send the JSON through a res.send() a middleware wrapped, as Express does', async () => {
      const sent: unknown[] = [];
      const response = await respond((req, res) => {
        const send = res.send;
        res.send = function (this: NodeResponse, body?: unknown) {
          sent.push(body);
          return send.call(this, `{"data":${body as string}}`);
        };
        res.json({ name: 'Grüß' });
      });

      expect(sent).toEqual(['{"name":"Grüß"}']);
      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(response.headers['content-length']).toBe(
        String(Buffer.byteLength('{"data":{"name":"Grüß"}}')),
      );
      expect(response.body.toString()).toBe('{"data":{"name":"Grüß"}}');
    });
  });

  // send() gets a string body, since it hands objects over to json()
  describe.each([
    { method: 'send', body: 'ignored' },
    { method: 'json', body: { ignored: true } },
  ] as const)(
    '$method() with a status that forbids a body',
    ({ method, body }) => {
      it.each([
        { statusCode: 204, contentLength: undefined },
        { statusCode: 205, contentLength: '0' },
        { statusCode: 304, contentLength: undefined },
      ])(
        'should end a $statusCode response without a body',
        async ({ statusCode, contentLength }) => {
          const response = await respond((req, res) =>
            res.status(statusCode)[method](body),
          );

          expect(response.statusCode).toBe(statusCode);
          expect(response.headers['content-type']).toBeUndefined();
          expect(response.headers['content-length']).toBe(contentLength);
          expect(response.body).toHaveLength(0);
        },
      );
    },
  );

  describe('set() and header()', () => {
    it.each(['set', 'header'] as const)(
      '%s() should set a header and return the response',
      async method => {
        let chained = false;
        const response = await respond((req, res) => {
          chained = res[method]('X-Powered-By', 'Nest') === res;
          res.end();
        });

        expect(chained).toBe(true);
        expect(response.headers['x-powered-by']).toBe('Nest');
      },
    );

    it.each(['set', 'header'] as const)(
      '%s() should set every header of an object',
      async method => {
        let chained = false;
        const response = await respond((req, res) => {
          chained =
            res[method]({ 'X-Request-Id': 'abc', 'X-Retry': 3 }) === res;
          res.end();
        });

        expect(chained).toBe(true);
        expect(response.headers['x-request-id']).toBe('abc');
        expect(response.headers['x-retry']).toBe('3');
      },
    );

    it('should convert values, and the items of an array, to strings', async () => {
      const values = await inspect((req, res) => {
        res.set('X-Count', 3).set('X-List', [1, 'two']);
        return [res.getHeader('X-Count'), res.getHeader('X-List')];
      });

      expect(values).toEqual(['3', ['1', 'two']]);
    });

    it.each(['set', 'header'] as const)(
      '%s() should add the charset to a Content-Type, as Express does',
      async method => {
        const response = await respond((req, res) => {
          res[method]('Content-Type', 'text/html').end();
        });

        expect(response.headers['content-type']).toBe(
          'text/html; charset=utf-8',
        );
      },
    );

    it('should add the charset to a Content-Type given in an object', async () => {
      const response = await respond((req, res) => {
        res.set({ 'content-type': 'application/json' }).end();
      });

      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
    });

    it.each([
      ['text/html; charset=latin1', 'text/html; charset=latin1'],
      ['application/vnd.api+json', 'application/vnd.api+json'],
      ['image/png', 'image/png'],
      ['unknown', 'unknown'],
    ])(
      'should leave the Content-Type "%s" as "%s"',
      async (value, contentType) => {
        const response = await respond((req, res) => {
          res.set('Content-Type', value).end();
        });

        expect(response.headers['content-type']).toBe(contentType);
      },
    );

    it('should reject an array as the Content-Type, as Express does', async () => {
      const error = await inspect((req, res) => {
        try {
          res.set('Content-Type', ['text/html', 'text/plain']);
        } catch (err) {
          return err instanceof TypeError ? err.message : 'wrong error';
        }
      });

      expect(error).toBe('Content-Type cannot be set to an Array');
    });
  });

  describe('get()', () => {
    it('should return a header set earlier, case-insensitively', async () => {
      const values = await inspect((req, res) => {
        res.setHeader('X-Request-Id', 'abc');
        return [res.get('X-Request-Id'), res.get('x-request-id')];
      });

      expect(values).toEqual(['abc', 'abc']);
    });

    it('should return undefined for a header that was not set', async () => {
      expect(await inspect((req, res) => res.get('X-Missing'))).toBeUndefined();
    });
  });

  describe('type()', () => {
    it.each([
      ['.html', 'text/html; charset=utf-8'],
      ['JSON', 'application/json; charset=utf-8'],
      ['png', 'image/png'],
    ])('should look up "%s" as Express does', async (type, contentType) => {
      const response = await respond((req, res) => res.type(type).end());

      expect(response.headers['content-type']).toBe(contentType);
    });

    // The same content types as Express' mime lookup
    it.each([
      ['json', 'application/json; charset=utf-8'],
      ['html', 'text/html; charset=utf-8'],
      ['text', 'text/plain; charset=utf-8'],
      ['txt', 'text/plain; charset=utf-8'],
      ['xml', 'application/xml'],
      ['js', 'text/javascript; charset=utf-8'],
      ['css', 'text/css; charset=utf-8'],
      ['bin', 'application/octet-stream'],
    ])('should map "%s" to "%s"', async (type, contentType) => {
      const response = await respond((req, res) => res.type(type).end());

      expect(response.headers['content-type']).toBe(contentType);
    });

    it.each(['application/vnd.api+json', 'image/svg+xml'])(
      'should use the full MIME type "%s" as is',
      async type => {
        const response = await respond((req, res) => res.type(type).end());

        expect(response.headers['content-type']).toBe(type);
      },
    );

    it.each([
      ['text/html', 'text/html; charset=utf-8'],
      ['application/json', 'application/json; charset=utf-8'],
      ['text/html; charset=latin1', 'text/html; charset=latin1'],
    ])(
      'should add the charset to the full MIME type "%s" as Express does',
      async (type, contentType) => {
        const response = await respond((req, res) => res.type(type).end());

        expect(response.headers['content-type']).toBe(contentType);
      },
    );

    it('should fall back to application/octet-stream for an unknown type', async () => {
      const response = await respond((req, res) => res.type('unknown').end());

      expect(response.headers['content-type']).toBe('application/octet-stream');
    });

    it('should return the response', async () => {
      expect(await inspect((req, res) => res.type('json') === res)).toBe(true);
    });
  });

  describe('sendStatus()', () => {
    it.each([204, 304])(
      'should send %i without a body or Content-Type',
      async statusCode => {
        const response = await respond((req, res) =>
          res.sendStatus(statusCode),
        );

        expect(response.statusCode).toBe(statusCode);
        expect(response.headers['content-type']).toBeUndefined();
        expect(response.headers['content-length']).toBeUndefined();
        expect(response.body).toHaveLength(0);
      },
    );

    it('should send 205 without a body or Content-Type, and a zero Content-Length', async () => {
      const response = await respond((req, res) => res.sendStatus(205));

      expect(response.statusCode).toBe(205);
      expect(response.headers['content-type']).toBeUndefined();
      expect(response.headers['content-length']).toBe('0');
      expect(response.body).toHaveLength(0);
    });

    it.each([
      [200, 'OK'],
      [404, 'Not Found'],
      [503, 'Service Unavailable'],
    ])('should send %i with "%s" as a text body', async (statusCode, text) => {
      const response = await respond((req, res) => res.sendStatus(statusCode));

      expect(response.statusCode).toBe(statusCode);
      expect(response.headers['content-type']).toBe(
        'text/plain; charset=utf-8',
      );
      expect(response.body.toString()).toBe(text);
    });

    it('should send the status code itself when it has no reason phrase', async () => {
      const response = await respond((req, res) => res.sendStatus(599));

      expect(response.statusCode).toBe(599);
      expect(response.body.toString()).toBe('599');
    });
  });
});

describe('endWithoutBody', () => {
  it.each([200, 201, 404])(
    'should leave a %i response untouched',
    async statusCode => {
      let ended: boolean | undefined;
      let writableEnded: boolean | undefined;
      const response = await respond((req, res) => {
        res.statusCode = statusCode;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Length', '5');
        ended = endWithoutBody(res);
        writableEnded = res.writableEnded;
        res.end('hello');
      });

      expect(ended).toBe(false);
      expect(writableEnded).toBe(false);
      expect(response.statusCode).toBe(statusCode);
      expect(response.headers['content-type']).toBe('text/plain');
      expect(response.headers['content-length']).toBe('5');
      expect(response.body.toString()).toBe('hello');
    },
  );

  it.each([
    { statusCode: 204, contentLength: undefined },
    { statusCode: 205, contentLength: '0' },
    { statusCode: 304, contentLength: undefined },
  ])(
    'should end a $statusCode response without a body or the headers describing one',
    async ({ statusCode, contentLength }) => {
      let ended: boolean | undefined;
      let writableEnded: boolean | undefined;
      const response = await respond((req, res) => {
        res.statusCode = statusCode;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Length', '5');
        res.setHeader('Transfer-Encoding', 'chunked');
        res.setHeader('ETag', '"v1"');
        ended = endWithoutBody(res);
        writableEnded = res.writableEnded;
      });

      expect(ended).toBe(true);
      expect(writableEnded).toBe(true);
      expect(response.statusCode).toBe(statusCode);
      expect(response.headers['content-type']).toBeUndefined();
      expect(response.headers['transfer-encoding']).toBeUndefined();
      expect(response.headers['content-length']).toBe(contentLength);
      expect(response.headers.etag).toBe('"v1"');
      expect(response.body).toHaveLength(0);
    },
  );
});
