import {
  BadRequestException,
  HttpException,
  RequestMethod,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { EventEmitter } from 'events';
import express from 'express';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import * as http from 'http';
import createHttpError from 'http-errors';
import * as net from 'net';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable, Writable } from 'stream';
import request from 'supertest';

describe('ExpressAdapter', () => {
  afterEach(() => vi.restoreAllMocks());
  let expressAdapter: ExpressAdapter;

  beforeEach(() => {
    expressAdapter = new ExpressAdapter();
  });

  describe('setErrorHandler', () => {
    it.each([
      { prefix: 'api', path: '/api' },
      { prefix: '/api', path: '/api' },
      { prefix: 'api/', path: '/api' },
      { prefix: '/api/', path: '/api' },
      { prefix: 'api/v1/', path: '/api/v1' },
    ])(
      'should mount the error handler at $path and the root for prefix $prefix',
      ({ prefix, path }) => {
        const expressInstance = expressAdapter.getInstance();
        const useSpy = vi.spyOn(expressInstance, 'use');
        const handler = vi.fn();

        expressAdapter.setErrorHandler(handler, prefix);

        expect(useSpy).toHaveBeenCalledTimes(2);
        expect(useSpy).toHaveBeenCalledWith(path, expect.any(Function));
        expect(useSpy).toHaveBeenCalledWith(handler);
      },
    );

    it.each([undefined, '', '/'])(
      'should mount only the root error handler for prefix %j',
      prefix => {
        const useSpy = vi.spyOn(expressAdapter.getInstance(), 'use');
        const handler = vi.fn();

        expressAdapter.setErrorHandler(handler, prefix);

        expect(useSpy).toHaveBeenCalledExactlyOnceWith(handler);
      },
    );
  });

  describe('setNotFoundHandler', () => {
    it.each([
      { prefix: 'api', path: '/api' },
      { prefix: '/api', path: '/api' },
      { prefix: 'api/', path: '/api' },
      { prefix: '/api/', path: '/api' },
      { prefix: 'api/v1/', path: '/api/v1' },
    ])(
      'should mount the not-found handler at $path for prefix $prefix',
      ({ prefix, path }) => {
        const expressInstance = expressAdapter.getInstance();
        const useSpy = vi.spyOn(expressInstance, 'use');

        expressAdapter.setNotFoundHandler(vi.fn(), prefix);

        expect(useSpy).toHaveBeenCalledExactlyOnceWith(
          path,
          expect.any(Function),
        );
      },
    );

    it.each([undefined, '', '/'])(
      'should mount only the root not-found handler for prefix %j',
      prefix => {
        const useSpy = vi.spyOn(expressAdapter.getInstance(), 'use');

        expressAdapter.setNotFoundHandler(vi.fn(), prefix);

        expect(useSpy).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
      },
    );

    it('should mount the handler on every excluded path, for every method', () => {
      // An excluded path lives at the root, so the prefix router never sees a
      // request for it. `all`, not the method the exclusion names: the methods
      // it leaves out are the misses this answers.
      const expressInstance = expressAdapter.getInstance();
      const allSpy = vi.spyOn(expressInstance, 'all');
      const handler = vi.fn();

      expressAdapter.setNotFoundHandler(handler, 'api', [
        { path: 'hello', method: RequestMethod.GET },
        { path: '/health/{*splat}', method: RequestMethod.ALL },
      ]);

      expect(allSpy).toHaveBeenCalledTimes(2);
      expect(allSpy).toHaveBeenCalledWith('/hello', handler);
      expect(allSpy).toHaveBeenCalledWith('/health/{*splat}', handler);
    });

    it('should mount nothing extra when nothing is excluded', () => {
      const expressInstance = expressAdapter.getInstance();
      const allSpy = vi.spyOn(expressInstance, 'all');

      expressAdapter.setNotFoundHandler(vi.fn(), 'api', []);

      expect(allSpy).not.toHaveBeenCalled();
    });

    it('should ignore excluded paths when there is no prefix', () => {
      // Without a prefix the root handler already covers them, so a second
      // mount would only add a route that can never be reached first.
      const expressInstance = expressAdapter.getInstance();
      const allSpy = vi.spyOn(expressInstance, 'all');

      expressAdapter.setNotFoundHandler(vi.fn(), undefined, [
        { path: 'hello', method: RequestMethod.GET },
      ]);

      expect(allSpy).not.toHaveBeenCalled();
    });
  });

  describe('getRouteMatchingOptions', () => {
    it('should match paths case-insensitively and ignore a trailing slash by default', () => {
      expect(expressAdapter.getRouteMatchingOptions()).toEqual({
        caseSensitive: false,
        ignoreTrailingSlash: true,
      });
    });

    it('should follow the "case sensitive routing" and "strict routing" settings', () => {
      const app = express();
      app.set('case sensitive routing', true);
      app.set('strict routing', true);

      expect(new ExpressAdapter(app).getRouteMatchingOptions()).toEqual({
        caseSensitive: true,
        ignoreTrailingSlash: false,
      });
    });

    it('should ignore settings changed after the router was created, as the router does', () => {
      const app = express();
      app.use((_req, _res, next) => next());
      app.set('case sensitive routing', true);
      app.set('strict routing', true);

      expect(new ExpressAdapter(app).getRouteMatchingOptions()).toEqual({
        caseSensitive: false,
        ignoreTrailingSlash: true,
      });
    });
  });

  describe('createMiddlewareFactory', () => {
    // Plain-path routes such as forRoutes('*') carry no request method
    // (see RoutesMapper.getRouteInfoFromPath).
    const NO_REQUEST_METHOD = -1 as RequestMethod;

    it.each([
      {
        method: NO_REQUEST_METHOD,
        path: '/api$',
        expressMethod: 'all',
        registeredPath: '/api',
      },
      {
        method: NO_REQUEST_METHOD,
        path: '/api/v1$',
        expressMethod: 'all',
        registeredPath: '/api/v1',
      },
      {
        method: RequestMethod.GET,
        path: '/api$',
        expressMethod: 'get',
        registeredPath: '/api',
      },
    ] as const)(
      'should register the exact-match path $path through "$expressMethod" at $registeredPath',
      ({ method, path, expressMethod, registeredPath }) => {
        const expressInstance = expressAdapter.getInstance();
        const routeSpy = vi.spyOn(expressInstance, expressMethod);
        const useSpy = vi.spyOn(expressInstance, 'use');
        const handler = vi.fn();

        expressAdapter.createMiddlewareFactory(method)(path, handler);

        expect(routeSpy).toHaveBeenCalledExactlyOnceWith(
          registeredPath,
          expect.any(Function),
        );
        expect(useSpy).not.toHaveBeenCalled();
      },
    );

    it('should register the middleware itself on the exact-match path', () => {
      const allSpy = vi.spyOn(expressAdapter.getInstance(), 'all');
      const middleware = vi.fn();

      expressAdapter.createMiddlewareFactory(NO_REQUEST_METHOD)(
        '/api$',
        middleware,
      );

      // "/api" also matches "/api/", which "/api/*path" would not
      expect(allSpy).toHaveBeenCalledExactlyOnceWith('/api', middleware);
    });

    it('should register the exact-match path with a trailing slash too with "strict routing"', () => {
      const expressInstance = express();
      expressInstance.set('strict routing', true);
      const allSpy = vi.spyOn(expressInstance, 'all');
      const middleware = vi.fn();

      new ExpressAdapter(expressInstance).createMiddlewareFactory(
        NO_REQUEST_METHOD,
      )('/api$', middleware);

      // Under "strict routing" neither "/api" nor "/api/*path" matches "/api/"
      expect(allSpy.mock.calls).toEqual([
        ['/api/', middleware],
        ['/api', middleware],
      ]);
    });
  });

  describe('registerParserMiddleware', () => {
    it('should register the express built-in parsers for json and urlencoded payloads', () => {
      const expressInstance = express();
      const jsonParserInstance = express.json();
      const urlencodedInstance = express.urlencoded();
      const jsonParserSpy = vi
        .spyOn(express, 'json')
        .mockReturnValue(jsonParserInstance as any);
      const urlencodedParserSpy = vi
        .spyOn(express, 'urlencoded')
        .mockReturnValue(urlencodedInstance as any);
      const useSpy = vi.spyOn(expressInstance, 'use');
      const expressAdapter = new ExpressAdapter(expressInstance);
      useSpy.mockClear();

      expressAdapter.registerParserMiddleware();

      expect(useSpy).toHaveBeenCalledTimes(2);
      expect(useSpy).toHaveBeenCalledWith(jsonParserInstance);
      expect(useSpy).toHaveBeenCalledWith(urlencodedInstance);
      expect(jsonParserSpy).toHaveBeenCalledWith({});
      expect(urlencodedParserSpy).toHaveBeenCalledWith({ extended: true });
    });

    it('should not register default parsers if custom parsers have already been registered', () => {
      const expressInstance = express();
      expressInstance.use(function jsonParser() {});
      expressInstance.use(function urlencodedParser() {});
      const useSpy = vi.spyOn(expressInstance, 'use');
      const expressAdapter = new ExpressAdapter(expressInstance);
      useSpy.mockClear();

      expressAdapter.registerParserMiddleware();

      expect(useSpy).not.toHaveBeenCalled();
    });
  });

  describe('reply', () => {
    const createResponse = () => ({
      status: vi.fn(),
      send: vi.fn(),
      json: vi.fn(),
      getHeader: vi.fn(),
      setHeader: vi.fn(),
    });

    it('should apply the given status code', () => {
      const response = createResponse();

      expressAdapter.reply(response, { message: 'Oops' }, 404);

      expect(response.status).toHaveBeenCalledWith(404);
    });

    it('should not apply any status code when it is omitted', () => {
      const response = createResponse();

      expressAdapter.reply(response, { message: 'Hello' });

      expect(response.status).not.toHaveBeenCalled();
    });

    it('should apply falsy status codes instead of dropping them', () => {
      // "0" and "NaN" are falsy, but they were still passed in. Forwarding them
      // lets express reject the value, whereas skipping the call leaves the
      // status that was set before the handler ran (200/201), so an error would
      // be sent with a successful status code.
      for (const statusCode of [0, NaN]) {
        const response = createResponse();

        expressAdapter.reply(response, { message: 'Oops' }, statusCode);

        expect(response.status).toHaveBeenCalledWith(statusCode);
      }
    });

    it.each([
      'application/json; charset=utf-8',
      'application/problem+json',
      'application/vnd.api+json; charset=utf-8',
      'Application/JSON',
    ])('should keep the "%s" JSON content type for error bodies', type => {
      const response = createResponse();
      response.getHeader.mockReturnValue(type);
      const warnSpy = vi
        .spyOn((expressAdapter as any).logger, 'warn')
        .mockImplementation(() => {});

      expressAdapter.reply(response, { statusCode: 400, message: 'Oops' }, 400);

      expect(response.setHeader).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(response.json).toHaveBeenCalled();
    });

    it('should force a JSON content type for error bodies sent with a non-JSON content type', () => {
      const response = createResponse();
      response.getHeader.mockReturnValue('text/html');

      expressAdapter.reply(response, { statusCode: 400, message: 'Oops' }, 400);

      expect(response.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/json',
      );
    });

    it('should force a JSON content type for error bodies without a "statusCode"', () => {
      const response = createResponse();
      response.getHeader.mockReturnValue('text/html');
      const warnSpy = vi
        .spyOn((expressAdapter as any).logger, 'warn')
        .mockImplementation(() => {});
      // A custom HttpException body, e.g. new HttpException({ ... }, 404)
      const body = { status: 404, error: '<img src=x onerror=alert(1)>' };

      expressAdapter.reply(response, body, 404);

      expect(response.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/json',
      );
      expect(warnSpy).toHaveBeenCalled();
      expect(response.json).toHaveBeenCalledWith(body);
    });

    it('should send the standard body of the status for an Error body', () => {
      const response = Object.assign(createResponse(), { statusCode: 200 });
      response.status.mockImplementation(code => (response.statusCode = code));
      const error = Object.assign(new Error('invalid signature'), {
        config: { headers: { authorization: 'Bearer secret' } },
      });
      const exception = new UnauthorizedException(error);

      expressAdapter.reply(response, exception.getResponse(), 401);

      expect(response.json).toHaveBeenCalledExactlyOnceWith({
        statusCode: 401,
        message: 'Unauthorized',
      });
      expect(response.send).not.toHaveBeenCalled();
    });

    it('should keep the content type of a text body sent with an error status', () => {
      const response = createResponse();
      response.getHeader.mockReturnValue('text/html');

      expressAdapter.reply(response, '<h1>Not found</h1>', 404);

      expect(response.setHeader).not.toHaveBeenCalled();
      expect(response.send).toHaveBeenCalledWith('<h1>Not found</h1>');
    });

    describe('on a route that declares trailers', () => {
      // Node only sends a "Trailer" header with a chunked body
      const serve = (answer: (res: express.Response) => void) =>
        expressAdapter.getInstance().get('/', (_req, res) => {
          res.setHeader('Trailer', 'Content-MD5');
          answer(res);
        });

      it('should send an error body without the header', async () => {
        serve(res =>
          expressAdapter.reply(res, { statusCode: 400, message: 'Bad' }, 400),
        );

        const { headers } = await request(expressAdapter.getInstance())
          .get('/')
          .timeout(2000)
          .expect(400, { statusCode: 400, message: 'Bad' });
        expect(headers.trailer).toBeUndefined();
      });

      it('should send a file of known length without the header', async () => {
        serve(res =>
          expressAdapter.reply(res, new StreamableFile(Buffer.from('data'))),
        );

        const { headers } = await request(expressAdapter.getInstance())
          .get('/')
          .timeout(2000)
          .expect(200);
        expect(headers.trailer).toBeUndefined();
        expect(headers['content-length']).toBe('4');
      });

      it('should answer a file that failed before the reply', async () => {
        const source = new PassThrough();
        const file = new StreamableFile(source).setErrorLogger(() => {});
        source.destroy(new Error('ENOENT'));
        await new Promise(resolve => source.once('close', resolve));
        serve(res => expressAdapter.reply(res, file));

        await request(expressAdapter.getInstance())
          .get('/')
          .timeout(2000)
          .expect(400, 'Bad Request');
      });

      it('should answer a file with a 204 without the header', async () => {
        serve(res =>
          expressAdapter.reply(res, new StreamableFile(Buffer.from('x')), 204),
        );

        const { headers } = await request(expressAdapter.getInstance())
          .get('/')
          .timeout(2000)
          .expect(204);
        expect(headers.trailer).toBeUndefined();
      });

      it('should keep the header and the trailers of a chunked file', async () => {
        serve(res => {
          const source = Readable.from([Buffer.from('data')]);
          source.once('end', () => res.addTrailers({ 'Content-MD5': 'abc' }));
          expressAdapter.reply(res, new StreamableFile(source));
        });

        const response = await new Promise<http.IncomingMessage>(
          (resolve, reject) => {
            const server = expressAdapter
              .getInstance()
              .listen(0, '127.0.0.1', () => {
                const { port } = server.address() as AddressInfo;
                http
                  .get({ port, host: '127.0.0.1', path: '/' }, res => {
                    res.resume();
                    res.once('end', () => {
                      server.close();
                      resolve(res);
                    });
                  })
                  .on('error', reject);
              });
          },
        );
        expect(response.headers.trailer).toBe('Content-MD5');
        expect(response.trailers).toEqual({ 'content-md5': 'abc' });
      });

      it('should send a file to an HTTP/1.0 client without the header', async () => {
        serve(res =>
          expressAdapter.reply(
            res,
            new StreamableFile(Readable.from([Buffer.from('data')])),
          ),
        );

        const raw = await new Promise<string>((resolve, reject) => {
          const server = expressAdapter
            .getInstance()
            .listen(0, '127.0.0.1', () => {
              const { port } = server.address() as AddressInfo;
              let data = '';
              net
                .connect(port, '127.0.0.1', function () {
                  this.write('GET / HTTP/1.0\r\nHost: localhost\r\n\r\n');
                })
                .setEncoding('utf8')
                .on('data', chunk => (data += chunk))
                .on('end', () => {
                  server.close();
                  resolve(data);
                })
                .on('error', reject);
            });
        });
        expect(raw).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
        expect(raw).not.toMatch(/^Trailer:/im);
        expect(raw.endsWith('\r\n\r\ndata')).toBe(true);
      });
    });

    describe('when the body is a StreamableFile', () => {
      const createStreamResponse = () =>
        Object.assign(new PassThrough(), {
          getHeader: vi.fn(),
          setHeader: vi.fn(),
        });

      it('should destroy the source stream when the client disconnects', async () => {
        const source = new PassThrough();
        const errorHandler = vi.fn();
        const errorLogger = vi.fn();
        const file = new StreamableFile(source)
          .setErrorHandler(errorHandler)
          .setErrorLogger(errorLogger);
        const response = createStreamResponse();

        expressAdapter.reply(response, file);
        source.write('partial');
        response.destroy();

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
        expect(errorHandler).not.toHaveBeenCalled();
        expect(errorLogger).not.toHaveBeenCalled();
      });

      it('should destroy the source streams of pipelined responses when the connection closes', async () => {
        // Responses queued behind an unread one on the same connection: they
        // have no socket of their own, and may never be closed themselves
        const connection = Object.assign(new EventEmitter(), {
          destroyed: false,
        });
        const sources = Array.from({ length: 3 }, () => new PassThrough());
        for (const source of sources) {
          const response = Object.assign(createStreamResponse(), {
            req: { method: 'GET', socket: connection },
          });
          expressAdapter.reply(response, new StreamableFile(source));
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
        const response = createStreamResponse();
        response.destroy();
        await new Promise(resolve => setImmediate(resolve));

        expressAdapter.reply(response, new StreamableFile(source));

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
      });

      it('should report a source that failed before the reply to the error handler', async () => {
        // e.g. ENOENT from `fs.createReadStream()` while an interceptor awaits
        const source = new PassThrough();
        const errorHandler = vi.fn();
        const file = new StreamableFile(source).setErrorHandler(errorHandler);
        const response = createStreamResponse();
        const error = new Error('ENOENT');
        source.destroy(error);
        await new Promise(resolve => setImmediate(resolve));

        expressAdapter.reply(response, file);

        expect(errorHandler).toHaveBeenCalledWith(error, response);
        expect(response.setHeader).toHaveBeenCalledExactlyOnceWith(
          'Content-Type',
          'text/plain; charset=utf-8',
        );
      });

      it('should report a source destroyed before the reply without an error to the error handler', async () => {
        // e.g. a file stream closed while an interceptor awaits, which emits
        // no 'error', nor anything else that would end the response
        const source = new PassThrough();
        const errorHandler = vi.fn();
        const file = new StreamableFile(source).setErrorHandler(errorHandler);
        const response = createStreamResponse();
        source.destroy();
        await new Promise(resolve => setImmediate(resolve));

        expressAdapter.reply(response, file);

        expect(errorHandler).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'ERR_STREAM_PREMATURE_CLOSE' }),
          response,
        );
        expect(response.setHeader).toHaveBeenCalledExactlyOnceWith(
          'Content-Type',
          'text/plain; charset=utf-8',
        );
      });

      it.each(['get', 'head'] as const)(
        'should answer a source destroyed before the reply with a 400 (%s)',
        async method => {
          expressAdapter.getInstance().get('/', async (_req, res) => {
            const source = new PassThrough();
            const file = new StreamableFile(source).setErrorLogger(() => {});
            source.destroy();
            await new Promise(resolve => setImmediate(resolve));
            expressAdapter.reply(res, file);
          });

          await request(expressAdapter.getInstance())
            [method]('/')
            .timeout(2000)
            .expect(400);
        },
      );

      it.each(['get', 'head'] as const)(
        'should answer a premature close while waiting for the first chunk (%s)',
        async method => {
          expressAdapter.getInstance().get('/', (_req, res) => {
            const source = new PassThrough();
            const file = new StreamableFile(source).setErrorLogger(() => {});
            expressAdapter.reply(res, file);
            source.destroy();
          });

          await request(expressAdapter.getInstance())
            [method]('/')
            .timeout(2000)
            .expect(400);
        },
      );

      it('should not report a source without "readableEnded" that closes after its end', async () => {
        // e.g. a streamx stream, such as the archives of tar-stream. The file is
        // too large for the socket to take before the source closes.
        const content = Buffer.alloc(8 * 1024 * 1024, 'a');
        const source = new Readable({ read() {} });
        source.push(content);
        source.push(null);
        Object.defineProperty(source, 'readableEnded', { value: undefined });
        const errorLogger = vi.fn();
        const file = new StreamableFile(source).setErrorLogger(errorLogger);
        expressAdapter.getInstance().get('/', (_req, res) => {
          expressAdapter.reply(res, file);
        });

        const res = await request(expressAdapter.getInstance()).get('/');

        expect(res.status).toBe(200);
        expect(content.equals(res.body)).toBe(true);
        expect(errorLogger).not.toHaveBeenCalled();
      });

      it.each(['image/', 'pdf', 'image/png'])(
        'should answer a source that fails with a plain-text 400 (type "%s")',
        async type => {
          // e.g. a type built from a file name without an extension, and a
          // file that does not exist
          expressAdapter.getInstance().get('/', (_req, res) => {
            const source = new PassThrough();
            const file = new StreamableFile(source, { type }).setErrorLogger(
              () => {},
            );
            expressAdapter.reply(res, file);
            source.destroy(new Error('ENOENT'));
          });

          await request(expressAdapter.getInstance())
            .get('/')
            .timeout(2000)
            .expect(400, 'Bad Request')
            .expect('Content-Type', 'text/plain; charset=utf-8');
        },
      );

      it.each(['before', 'after'])(
        'should answer a source that fails %s the reply without the headers of the file',
        async moment => {
          expressAdapter.getInstance().get('/', async (_req, res) => {
            const source = new PassThrough();
            const file = new StreamableFile(source).setErrorLogger(() => {});
            res.set('Content-Disposition', 'attachment; filename="report.csv"');
            res.set('Content-Encoding', 'gzip');
            res.set('Content-Language', 'de');
            res.set('Content-Range', 'bytes 0-9/100');
            if (moment === 'before') {
              source.destroy(new Error('ENOENT'));
              await new Promise(resolve => setImmediate(resolve));
            }
            expressAdapter.reply(res, file);
            source.destroy(new Error('ENOENT'));
          });

          const { headers } = await request(expressAdapter.getInstance())
            .get('/')
            .timeout(2000)
            .expect(400, 'Bad Request')
            .expect('Content-Type', 'text/plain; charset=utf-8');
          expect(headers['content-disposition']).toBeUndefined();
          expect(headers['content-encoding']).toBeUndefined();
          expect(headers['content-language']).toBeUndefined();
          expect(headers['content-range']).toBeUndefined();
        },
      );

      describe.each(['before', 'after'])(
        'when a source fails %s the reply and has its own error handler',
        moment => {
          const answerWith = (answer: (res: any) => void) => {
            expressAdapter.getInstance().get('/', async (_req, res) => {
              const source = new PassThrough();
              const file = new StreamableFile(source, {
                type: 'application/pdf',
              }).setErrorHandler((_err, response) => answer(response));
              if (moment === 'before') {
                source.destroy(new Error('ENOENT'));
                await new Promise(resolve => setImmediate(resolve));
              }
              expressAdapter.reply(res, file);
              source.destroy(new Error('ENOENT'));
            });
            return request(expressAdapter.getInstance()).get('/').timeout(2000);
          };

          it.each([
            ['res.json()', (res: any) => res.status(404).json({ a: 1 })],
            ['res.send()', (res: any) => res.status(404).send({ a: 1 })],
          ])('should send an object as JSON (%s)', (_, answer) =>
            answerWith(answer)
              .expect(404, '{"a":1}')
              .expect('Content-Type', 'application/json; charset=utf-8'),
          );

          it('should send a string as plain text', () =>
            answerWith(res => res.status(404).send('<b>ENOENT</b>'))
              .expect(404, '<b>ENOENT</b>')
              .expect('Content-Type', 'text/plain; charset=utf-8'));

          it('should keep the type the error handler sets', () =>
            answerWith(res =>
              res.status(404).type('application/problem+json').json({ a: 1 }),
            )
              .expect(404, '{"a":1}')
              .expect('Content-Type', /^application\/problem\+json/));
        },
      );

      it('should destroy the response when the error handler throws', async () => {
        const logger = vi
          .spyOn((expressAdapter as any).logger, 'error')
          .mockImplementation(() => {});
        const source = new PassThrough();
        const handlerError = new TypeError('invalid media type');
        const file = new StreamableFile(source).setErrorHandler(() => {
          throw handlerError;
        });
        const response = createStreamResponse();

        expressAdapter.reply(response, file);
        source.destroy(new Error('ENOENT'));

        await vi.waitFor(() => expect(response.destroyed).toBe(true));
        expect(logger).toHaveBeenCalledWith(handlerError);
      });

      it('should destroy the response when an async error handler rejects', async () => {
        const logger = vi
          .spyOn((expressAdapter as any).logger, 'error')
          .mockImplementation(() => {});
        const source = new PassThrough();
        const handlerError = new Error(
          'Cannot set headers after they are sent',
        );
        const file = new StreamableFile(source).setErrorHandler(async () => {
          await Promise.resolve();
          throw handlerError;
        });
        const response = createStreamResponse();

        expressAdapter.reply(response, file);
        source.destroy(new Error('ECONNRESET'));

        await vi.waitFor(() => expect(response.destroyed).toBe(true));
        expect(logger).toHaveBeenCalledWith(handlerError);
      });

      it.each([204, 304])(
        'should send a %i response with no body, Content-Type or Content-Length',
        async statusCode => {
          const source = Readable.from(['abcd']);
          expressAdapter.getInstance().get('/', (_req, res) => {
            expressAdapter.reply(
              res,
              new StreamableFile(source, { type: 'text/csv', length: 4 }),
              statusCode,
            );
          });

          const res = await request(expressAdapter.getInstance())
            .get('/')
            .expect(statusCode);

          expect(res.headers['content-type']).toBeUndefined();
          expect(res.headers['content-length']).toBeUndefined();
          expect(res.text).toBe('');
          expect(source.destroyed).toBe(true);
        },
      );

      it('should send a 205 response with no body or Content-Type, and a zero Content-Length', async () => {
        const source = Readable.from(['abcd']);
        expressAdapter.getInstance().get('/', (_req, res) => {
          expressAdapter.reply(
            res,
            new StreamableFile(source, { type: 'text/csv', length: 4 }),
            205,
          );
        });

        const res = await request(expressAdapter.getInstance())
          .get('/')
          .expect(205);

        expect(res.headers['content-type']).toBeUndefined();
        expect(res.headers['content-length']).toBe('0');
        expect(res.text).toBe('');
        expect(source.destroyed).toBe(true);
      });

      it('should set the Content-Length of the file', () => {
        const response = createStreamResponse();

        expressAdapter.reply(
          response,
          new StreamableFile(Buffer.from('hello world'), { length: 11 }),
        );

        expect(response.setHeader).toHaveBeenCalledWith('Content-Length', 11);
      });

      it('should leave out the Content-Length when the Transfer-Encoding is set', () => {
        const response = createStreamResponse();
        response.getHeader.mockImplementation(name =>
          name === 'Transfer-Encoding' ? 'chunked' : undefined,
        );

        expressAdapter.reply(
          response,
          new StreamableFile(Buffer.from('hello world'), { length: 11 }),
        );

        expect(response.setHeader).not.toHaveBeenCalledWith(
          'Content-Length',
          expect.anything(),
        );
      });

      it('should not destroy a source that has ended', async () => {
        const source = new PassThrough({ autoDestroy: false });
        const response = createStreamResponse();
        response.resume();

        expressAdapter.reply(response, new StreamableFile(source));
        source.end('done');
        await new Promise(resolve => response.once('end', resolve));
        await new Promise(resolve => setImmediate(resolve));

        expect(source.readableEnded).toBe(true);
        expect(source.destroyed).toBe(false);
      });

      it('should keep the source open while the response is being written', async () => {
        const source = new PassThrough();
        const response = createStreamResponse();
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));

        expressAdapter.reply(response, new StreamableFile(source));
        source.write('first');
        await new Promise(resolve => setImmediate(resolve));

        expect(source.destroyed).toBe(false);
        source.end('second');
        await new Promise(resolve => response.once('end', resolve));
        expect(Buffer.concat(chunks).toString()).toBe('firstsecond');
      });

      describe('when the source is in object mode', () => {
        it('should send the strings and bytes it emits', async () => {
          const source = Readable.from([
            'first ',
            Buffer.from('second '),
            new Uint8Array([116, 104, 105, 114, 100]),
          ]);
          const response = createStreamResponse();
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(chunk));

          expressAdapter.reply(response, new StreamableFile(source));
          await new Promise(resolve => response.once('end', resolve));

          expect(Buffer.concat(chunks).toString()).toBe('first second third');
        });

        it('should write an empty first chunk, which sends the headers early', async () => {
          const source = Readable.from(['', 'later']);
          const response = createStreamResponse();
          const write = vi.spyOn(response, 'write');
          response.resume();

          expressAdapter.reply(response, new StreamableFile(source));
          await new Promise(resolve => response.once('end', resolve));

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
              expressAdapter.reply(response, file);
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
              response,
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
          expressAdapter.getInstance().get('/', (_req, res) => {
            const file = new StreamableFile(
              Readable.from([{ id: 1 }]),
            ).setErrorLogger(() => {});
            expressAdapter.reply(res, file);
          });

          await request(expressAdapter.getInstance())
            .get('/')
            .timeout(2000)
            .expect(400, 'Bad Request');
        });

        it('should abort the response for such a chunk after some data', async () => {
          const response = createStreamResponse();
          const end = vi.spyOn(response, 'end');
          let headersSent = false;
          Object.defineProperty(response, 'headersSent', {
            get: () => headersSent,
          });
          response.on('data', () => (headersSent = true));
          const file = new StreamableFile(
            Readable.from(['first', ['a', 'b']]),
          ).setErrorLogger(() => {});

          expressAdapter.reply(response, file);

          await vi.waitFor(() => expect(response.destroyed).toBe(true));
          expect(headersSent).toBe(true);
          expect(end).not.toHaveBeenCalled();
        });

        it('should end the response for a source that has already ended', async () => {
          const source = Readable.from([]);
          source.resume();
          await new Promise(resolve => source.once('end', resolve));
          const response = createStreamResponse();
          response.resume();

          expressAdapter.reply(response, new StreamableFile(source));

          await new Promise(resolve => response.once('end', resolve));
        });
      });

      describe('for a HEAD request', () => {
        // Node discards what is written to a HEAD response, so its write()
        // never applies backpressure
        const createHeadResponse = () =>
          Object.assign(
            new Writable({
              write(_chunk, _encoding, callback) {
                callback();
              },
            }),
            {
              req: { method: 'HEAD' },
              getHeader: vi.fn(),
              setHeader: vi.fn(),
            },
          );

        it('should end the response without reading the whole source', async () => {
          const chunkCount = 1000;
          const chunk = Buffer.alloc(1024);
          let reads = 0;
          const source = new Readable({
            read() {
              this.push(++reads > chunkCount ? null : chunk);
            },
          });
          const response = createHeadResponse();

          expressAdapter.reply(response, new StreamableFile(source));
          await new Promise(resolve => response.once('finish', resolve));
          await vi.waitFor(() => expect(source.destroyed).toBe(true));

          expect(reads).toBeLessThan(chunkCount);
        });

        it('should end the response when the source has no data', async () => {
          const file = new StreamableFile(Buffer.alloc(0));
          await new Promise(resolve => setImmediate(resolve));
          const response = createHeadResponse();

          expressAdapter.reply(response, file);

          await new Promise(resolve => response.once('finish', resolve));
          expect(response.writableEnded).toBe(true);
        });

        it('should end the response when the source has already ended', async () => {
          const source = new Readable({ read() {} });
          source.push(null);
          source.resume();
          await new Promise(resolve => source.once('end', resolve));
          const response = createHeadResponse();

          expressAdapter.reply(response, new StreamableFile(source));

          await new Promise(resolve => response.once('finish', resolve));
          expect(response.writableEnded).toBe(true);
        });

        it('should leave an error opening the source to the error handler', async () => {
          const errorHandler = vi.fn();
          const source = new Readable({
            read() {
              this.destroy(new Error('ENOENT'));
            },
          });
          const response = createHeadResponse();

          expressAdapter.reply(
            response,
            new StreamableFile(source).setErrorHandler(errorHandler),
          );
          await vi.waitFor(() =>
            expect(errorHandler).toHaveBeenCalledWith(
              expect.objectContaining({ message: 'ENOENT' }),
              response,
            ),
          );

          expect(response.writableEnded).toBe(false);
        });

        it('should answer a route that declares trailers', async () => {
          expressAdapter.getInstance().get('/', (_req, res) => {
            res.setHeader('Trailer', 'Content-MD5');
            expressAdapter.reply(res, new StreamableFile(Buffer.from('data')));
          });

          const { headers } = await request(expressAdapter.getInstance())
            .head('/')
            .timeout(2000)
            .expect(200);
          expect(headers.trailer).toBeUndefined();
          expect(headers['content-length']).toBe('4');
        });

        it('should pass an error ending the response to the error handler', async () => {
          const errorHandler = vi.fn();
          const response = createHeadResponse();
          const endError = new Error('Invalid status message');
          vi.spyOn(response, 'end').mockImplementation(() => {
            throw endError;
          });

          expressAdapter.reply(
            response,
            new StreamableFile(Buffer.from('data')).setErrorHandler(
              errorHandler,
            ),
          );

          await vi.waitFor(() =>
            expect(errorHandler).toHaveBeenCalledWith(endError, response),
          );
        });
      });
    });

    it.each([
      ['a Buffer', Buffer.from([104, 255])],
      ['a Uint8Array', new Uint8Array([0, 104, 255, 0]).subarray(1, 3)],
      ['a Uint16Array', new Uint16Array(new Uint8Array([104, 255]).buffer)],
      ['a DataView', new DataView(new Uint8Array([104, 255]).buffer)],
    ])('should send the bytes of %s instead of its JSON', (_, body) => {
      const response = createResponse();

      expressAdapter.reply(response, body);

      expect(response.send).toHaveBeenCalledWith(Buffer.from([104, 255]));
      expect(response.json).not.toHaveBeenCalled();
    });

    it.each([
      ['an ArrayBuffer', new ArrayBuffer(2)],
      ['a SharedArrayBuffer', new SharedArrayBuffer(2)],
    ])('should send the bytes of %s', (_, body) => {
      const response = createResponse();
      new Uint8Array(body).set([104, 255]);

      expressAdapter.reply(response, body);

      expect(response.send).toHaveBeenCalledWith(Buffer.from([104, 255]));
      expect(response.json).not.toHaveBeenCalled();
    });

    it('should keep the content type of a binary body sent with an error status', () => {
      const response = createResponse();
      response.getHeader.mockReturnValue('image/png');

      expressAdapter.reply(response, Buffer.from([104, 255]), 404);

      expect(response.setHeader).not.toHaveBeenCalled();
      expect(response.send).toHaveBeenCalledWith(Buffer.from([104, 255]));
    });
  });

  describe('render', () => {
    // Renders "<view>:<variables>" without a template on disk
    class InlineView {
      readonly path: string;
      constructor(readonly name: string) {
        this.path = name;
      }
      render(
        options: Record<string, unknown>,
        callback: (err: Error | null, html?: string) => void,
      ) {
        const { name, user } = options;
        // Express calls back on a later tick for a synchronous engine
        process.nextTick(() =>
          callback(null, `${this.name}:${JSON.stringify({ name, user })}`),
        );
      }
    }

    beforeEach(() => {
      expressAdapter.getInstance().set('view', InlineView);
    });

    it('should render the variables the handler returned with res.locals', async () => {
      const viewModel = { name: 'Corner Shop' };
      expressAdapter.getInstance().get('/', (_req, res) => {
        res.locals.user = 'alice';
        expressAdapter.render(res, 'index', viewModel);
      });

      await request(expressAdapter.getInstance())
        .get('/')
        .expect(200, 'index:{"name":"Corner Shop","user":"alice"}');
    });

    it('should not add the res.locals of the request to the returned value', async () => {
      // e.g. a view model the controller keeps between requests
      const viewModel = { name: 'Corner Shop' };
      expressAdapter.getInstance().get('/', (_req, res) => {
        res.locals.user = 'alice';
        expressAdapter.render(res, 'index', viewModel);
      });

      await request(expressAdapter.getInstance()).get('/').expect(200);

      expect(viewModel).toEqual({ name: 'Corner Shop' });
      expect(JSON.stringify(viewModel)).toBe('{"name":"Corner Shop"}');
    });

    it('should pass on a value that is not an object as it is', () => {
      const response = { render: vi.fn() };

      expressAdapter.render(response, 'index', undefined);

      expect(response.render).toHaveBeenCalledWith(
        'index',
        undefined,
        expect.any(Function),
      );
    });

    it('should pass an error sending the html to the error handler', async () => {
      const errorHandler = vi.fn(
        (
          _err: Error,
          _req: express.Request,
          _res: express.Response,
          _next: express.NextFunction,
        ) => {},
      );
      const app = expressAdapter.getInstance();
      app.get('/', (_req, res) => {
        // e.g. a timeout middleware that answered and let the request go on
        res.status(503).send('Service Unavailable');
        expressAdapter.render(res, 'index', { name: 'Corner Shop' });
      });
      app.use(errorHandler);

      await request(app).get('/').expect(503, 'Service Unavailable');

      await vi.waitFor(() =>
        expect(errorHandler).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'ERR_HTTP_HEADERS_SENT' }),
          expect.anything(),
          expect.anything(),
          expect.any(Function),
        ),
      );
    });

    it('should pass a view error to the error handler', async () => {
      const viewError = new Error('Failed to render');
      expressAdapter.getInstance().set(
        'view',
        class extends InlineView {
          render(_options: unknown, callback: (err: Error) => void) {
            callback(viewError);
          }
        },
      );
      const app = expressAdapter.getInstance();
      app.get('/', (_req, res) => expressAdapter.render(res, 'index', {}));
      app.use(
        (
          err: Error,
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction,
        ) => res.status(500).send(err.message),
      );

      await request(app).get('/').expect(500, 'Failed to render');
    });
  });

  describe('useStaticAssets', () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'nest-static-'));
      await writeFile(join(root, 'report.txt'), 'report');
    });

    afterEach(() => rm(root, { recursive: true, force: true }));

    it('should end only the response when setHeaders throws', async () => {
      const logError = vi
        .spyOn(expressAdapter['logger'], 'error')
        .mockImplementation(() => {});
      const headerError = new Error('Invalid character in header content');
      expressAdapter.useStaticAssets(root, {
        setHeaders: () => {
          throw headerError;
        },
      });

      await expect(
        request(expressAdapter.getInstance()).get('/report.txt'),
      ).rejects.toThrow();
      expect(logError).toHaveBeenCalledWith(headerError);
    });

    it('should log a rejection of an async setHeaders', async () => {
      const logError = vi
        .spyOn(expressAdapter['logger'], 'error')
        .mockImplementation(() => {});
      const headerError = new Error('Lookup failed');
      expressAdapter.useStaticAssets(root, {
        setHeaders: async () => {
          throw headerError;
        },
      });

      await request(expressAdapter.getInstance())
        .get('/report.txt')
        .expect(200, 'report');
      await vi.waitFor(() =>
        expect(logError).toHaveBeenCalledWith(headerError),
      );
    });

    it('should call setHeaders with the arguments and receiver send gives it', async () => {
      const setHeaders = vi.fn(function (this: unknown, res: any) {
        res.setHeader('X-Report', 'yes');
      });
      expressAdapter.useStaticAssets(root, { prefix: '/files', setHeaders });

      await request(expressAdapter.getInstance())
        .get('/files/report.txt')
        .expect('X-Report', 'yes')
        .expect(200, 'report');
      expect(setHeaders).toHaveBeenCalledWith(
        expect.anything(),
        join(root, 'report.txt'),
        expect.objectContaining({ size: 6 }),
      );
      // send's SendStream
      expect(setHeaders.mock.contexts[0]).toBeInstanceOf(EventEmitter);
    });

    describe('with middleware mounted on a subdirectory', () => {
      let server: http.Server;

      beforeEach(async () => {
        await mkdir(join(root, 'payroll'));
        await mkdir(join(root, 'docs'));
        await writeFile(join(root, 'payroll', 'a.csv'), 'salaries');
        await writeFile(join(root, 'my file.txt'), 'spaced');
        await writeFile(join(root, 'café.txt'), 'accented');
        expressAdapter.use('/files/payroll', (req: any, res: any) => {
          res.status(401).end();
        });
        expressAdapter.useStaticAssets(root, { prefix: '/files' });
        server = expressAdapter.getInstance().listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
      });

      afterEach(
        () => new Promise<void>(resolve => server.close(() => resolve())),
      );

      // A raw request, so that the path reaches the server as written
      const get = (path: string) =>
        new Promise<{ status: number; text: string; location?: string }>(
          (resolve, reject) => {
            const { port } = server.address() as AddressInfo;
            http
              .get({ host: '127.0.0.1', port, path, agent: false }, res => {
                let text = '';
                res.setEncoding('utf8');
                res.on('data', chunk => (text += chunk));
                res.on('end', () =>
                  resolve({
                    status: res.statusCode!,
                    text,
                    location: res.headers.location,
                  }),
                );
              })
              .on('error', reject);
          },
        );

      it.each([
        '/files/payroll/a.csv',
        '/files/%70ayroll/a.csv',
        '/files//payroll/a.csv',
        '/files/payroll%2Fa.csv',
        '/files/./payroll/a.csv',
        '/files/x/../payroll/a.csv',
        '/files/%2e/payroll/a.csv',
        '/files/payroll%5Ca.csv',
      ])('should not serve %s past that middleware', async path => {
        const res = await get(path);

        expect(res.status).not.toBe(200);
        expect(res.text).not.toContain('salaries');
      });

      it.each([
        ['/files/report.txt?v=2', 'report'],
        ['/files/my%20file.txt', 'spaced'],
        ['/files/caf%C3%A9.txt', 'accented'],
      ])('should still serve %s', async (path, text) => {
        const res = await get(path);

        expect(res.status).toBe(200);
        expect(res.text).toBe(text);
      });

      it('should still redirect a directory to its path with a "/"', async () => {
        const res = await get('/files/docs');

        expect(res.status).toBe(301);
        expect(res.location).toBe('/files/docs/');
      });
    });
  });

  describe('enableCors', () => {
    // The route and an error handler, after the CORS middleware
    const serve = () =>
      expressAdapter
        .getInstance()
        .get('/', (_req, res) => res.send('ok'))
        .use(
          (
            err: Error,
            _req: express.Request,
            res: express.Response,
            _next: express.NextFunction,
          ) => res.status(500).send(err.message),
        );

    it('should fail the request when an async origin function rejects', async () => {
      expressAdapter.enableCors({
        origin: async () => {
          throw new Error('Tenant lookup failed');
        },
      });
      serve();

      await request(expressAdapter.getInstance())
        .get('/')
        .set('Origin', 'https://shop.example')
        .expect(500, 'Tenant lookup failed');
    });

    it('should fail the request when an async options delegate rejects', async () => {
      expressAdapter.enableCors(async () => {
        throw new Error('Tenant lookup failed');
      });
      serve();

      await request(expressAdapter.getInstance())
        .get('/')
        .set('Origin', 'https://shop.example')
        .expect(500, 'Tenant lookup failed');
    });

    it('should fail the request when the origin function of delegated options rejects', async () => {
      expressAdapter.enableCors((_req, callback) =>
        callback(null, {
          origin: async () => {
            throw new Error('Tenant lookup failed');
          },
        }),
      );
      serve();

      await request(expressAdapter.getInstance())
        .get('/')
        .set('Origin', 'https://shop.example')
        .expect(500, 'Tenant lookup failed');
    });

    it('should apply the origin an async origin function passes on', async () => {
      expressAdapter.enableCors({
        origin: async (origin, callback) => {
          await Promise.resolve();
          callback(null, origin);
        },
      });
      serve();

      await request(expressAdapter.getInstance())
        .get('/')
        .set('Origin', 'https://shop.example')
        .expect('Access-Control-Allow-Origin', 'https://shop.example')
        .expect(200, 'ok');
    });

    it('should log a rejection after the origin was passed on', async () => {
      const logError = vi
        .spyOn(expressAdapter['logger'], 'error')
        .mockImplementation(() => {});
      const lateError = new Error('Audit failed');
      expressAdapter.enableCors({
        origin: async (origin, callback) => {
          callback(null, origin);
          throw lateError;
        },
      });
      serve();

      await request(expressAdapter.getInstance())
        .get('/')
        .set('Origin', 'https://shop.example')
        .expect(200, 'ok');

      await vi.waitFor(() => expect(logError).toHaveBeenCalledWith(lateError));
    });
  });

  describe('mapException', () => {
    it('should map URIError with status code to BadRequestException', () => {
      // What the router throws for a malformed parameter
      const error = Object.assign(new URIError("Failed to decode param '%'"), {
        status: 400,
      });
      const result = expressAdapter.mapException(error) as BadRequestException;
      expect(result).toBeInstanceOf(BadRequestException);
      expect(result.getResponse()).toEqual(
        expect.objectContaining({ message: "Failed to decode param '%'" }),
      );
      expect(result.cause).toBe(error);
    });

    it('should map SyntaxError with status code to BadRequestException', () => {
      // What body-parser throws for malformed JSON
      const error = createHttpError(400, new SyntaxError('Unexpected token'));
      const result = expressAdapter.mapException(error) as BadRequestException;
      expect(result).toBeInstanceOf(BadRequestException);
      expect(result.cause).toBe(error);
    });

    it.each([
      // e.g. a view that decodes a query param, as a template engine reports it
      [
        'URIError',
        new URIError(
          'views/login.ejs:3\n 1| <%# internal note %>\n\nURI malformed',
        ),
      ],
      ['SyntaxError', new SyntaxError('views/login.ejs:5\n\nUnexpected token')],
    ])('should not map a %s without a status code', (_, error) => {
      expect(expressAdapter.mapException(error)).toBe(error);
    });

    it('should not map a SyntaxError of another status code', () => {
      const error = Object.assign(new SyntaxError('internal detail'), {
        status: 500,
      });
      expect(expressAdapter.mapException(error)).toBe(error);
    });

    it('should return error if it is not handler Error', () => {
      const error = new Error('Test error');
      const result = expressAdapter.mapException(error);
      expect(result).toBe(error);
    });

    it('should map an http-errors error to an HttpException with its status', () => {
      const error = createHttpError(413, 'request entity too large');
      const result = expressAdapter.mapException(error) as HttpException;
      expect(result).toBeInstanceOf(HttpException);
      expect(result.getStatus()).toBe(413);
      expect(result.getResponse()).toBe('request entity too large');
      expect(result.cause).toBe(error);
    });

    it('should not expose the message of an http-errors error with expose: false', () => {
      const error = createHttpError(404, 'internal detail', { expose: false });
      const result = expressAdapter.mapException(error) as HttpException;
      expect(result.getStatus()).toBe(404);
      expect(result.getResponse()).toBe('Not Found');
    });

    it.each([500, 503])(
      'should not map an http-errors error with status %i',
      status => {
        const error = createHttpError(status, 'internal detail');
        expect(expressAdapter.mapException(error)).toBe(error);
      },
    );
  });

  describe('kept-alive connections while shutting down', () => {
    let agent: http.Agent;

    beforeEach(() => {
      agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    });

    afterEach(async () => {
      agent.destroy();
      await expressAdapter.close();
    });

    const listen = async () => {
      expressAdapter.initHttpServer({});
      await new Promise<void>(resolve =>
        expressAdapter.listen(0, '127.0.0.1', resolve),
      );
      return (expressAdapter.getHttpServer().address() as AddressInfo).port;
    };

    const get = (port: number) =>
      new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/', agent }, res =>
            res.resume().on('end', () => resolve(res)),
          )
          .on('error', reject);
      });

    it('should close the connection of a response sent once shutting down', async () => {
      expressAdapter.get('/', (req, res) => res.send('ok'));
      const port = await listen();

      const before = await get(port);
      expressAdapter.beforeClose();
      const during = await get(port);

      expect(before.headers.connection).toBe('keep-alive');
      expect(during.statusCode).toBe(200);
      expect(during.headers.connection).toBe('close');
    });

    it('should close once the requests in flight are answered, without waiting for their connections to time out', async () => {
      let answer!: () => void;
      const received = new Promise<void>(resolve =>
        expressAdapter.get('/', (req, res) => {
          answer = () => res.send('done');
          resolve();
        }),
      );
      const port = await listen();
      // Far longer than the test may take
      expressAdapter.getHttpServer().keepAliveTimeout = 60_000;

      const response = get(port);
      await received;
      const closing = expressAdapter.close();
      answer();

      expect((await response).headers.connection).toBe('close');
      await closing;
    });
  });
});
