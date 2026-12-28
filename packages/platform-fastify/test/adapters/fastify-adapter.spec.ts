import { FastifyAdapter } from '../../adapters/fastify-adapter';
import {
  FASTIFY_ROUTE_CONFIG_METADATA,
  FASTIFY_ROUTE_CONSTRAINTS_METADATA,
  FASTIFY_ROUTE_SCHEMA_METADATA,
} from '../../constants.js';
import { createError } from '@fastify/error';
import middie from '@fastify/middie';
import createHttpError from 'http-errors';
import {
  HttpException,
  Logger,
  RawBodyRequest,
  RequestMethod,
  StreamableFile,
  VERSION_NEUTRAL,
  VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import { LegacyRouteConverter } from '@nestjs/core/internal';
import {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  fastify,
} from 'fastify';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import * as http from 'http';
import { inject } from 'light-my-request';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';

describe('FastifyAdapter', () => {
  let fastifyAdapter: FastifyAdapter;

  beforeEach(() => {
    fastifyAdapter = new FastifyAdapter();
  });

  afterEach(() => vi.restoreAllMocks());

  describe('reply', () => {
    const createReply = () => ({
      status: vi.fn(),
      send: vi.fn(),
      getHeader: vi.fn(),
      header: vi.fn(),
    });

    it('should apply the given status code', () => {
      const reply = createReply();

      fastifyAdapter.reply(reply as any, { message: 'Oops' }, 404);

      expect(reply.status).toHaveBeenCalledWith(404);
    });

    it('should not apply any status code when it is omitted', () => {
      const reply = createReply();

      fastifyAdapter.reply(reply as any, { message: 'Hello' });

      expect(reply.status).not.toHaveBeenCalled();
    });

    it('should apply falsy status codes instead of dropping them', () => {
      // "0" and "NaN" are falsy, but they were still passed in. Forwarding them
      // lets fastify reject the value, whereas skipping the call leaves the
      // status that was set before the handler ran (200/201), so an error would
      // be sent with a successful status code.
      for (const statusCode of [0, NaN]) {
        const reply = createReply();

        fastifyAdapter.reply(reply as any, { message: 'Oops' }, statusCode);

        expect(reply.status).toHaveBeenCalledWith(statusCode);
      }
    });

    it('should keep a JSON content type that carries parameters', () => {
      const reply = createReply();
      reply.getHeader.mockReturnValue('application/json; charset=utf-8');

      fastifyAdapter.reply(
        reply as any,
        { statusCode: 400, message: 'Oops' },
        400,
      );

      expect(reply.header).not.toHaveBeenCalled();
    });

    it.each([
      'application/problem+json',
      'application/vnd.api+json; charset=utf-8',
      'Application/JSON',
    ])('should keep the "%s" JSON content type for error bodies', type => {
      const reply = createReply();
      reply.getHeader.mockReturnValue(type);
      const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => {});

      fastifyAdapter.reply(
        reply as any,
        { statusCode: 400, message: 'Oops' },
        400,
      );

      expect(reply.header).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('should force a JSON content type for error bodies sent with a non-JSON content type', () => {
      const reply = createReply();
      reply.getHeader.mockReturnValue('text/html');

      fastifyAdapter.reply(
        reply as any,
        { statusCode: 400, message: 'Oops' },
        400,
      );

      expect(reply.header).toHaveBeenCalledWith(
        'Content-Type',
        'application/json',
      );
    });

    it.each([
      ['without a "statusCode"', { errors: ['name is required'] }, 400],
      [
        'with a "statusCode" when no status code is given',
        { statusCode: 404 },
        undefined,
      ],
    ])(
      'should force a JSON content type for error bodies %s',
      (_, body, statusCode) => {
        const reply = createReply();
        reply.getHeader.mockReturnValue('text/html');
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => {});

        fastifyAdapter.reply(reply as any, body, statusCode);

        expect(reply.header).toHaveBeenCalledWith(
          'Content-Type',
          'application/json',
        );
        expect(warnSpy).toHaveBeenCalled();
        expect(reply.send).toHaveBeenCalledWith(body);
      },
    );

    it.each([
      ['a Buffer error body', Buffer.from('id,name'), 404],
      ['a stream error body', new PassThrough(), 404],
      ['a web stream error body', new ReadableStream(), 404],
      ['a Response error body', new Response('id,name'), 404],
      ['an object body with a successful status', { id: 1 }, 200],
    ])('should keep the content type of %s', (_, body, statusCode) => {
      const reply = createReply();
      reply.getHeader.mockReturnValue('text/csv');

      fastifyAdapter.reply(reply as any, body, statusCode);

      expect(reply.header).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith(body);
    });

    it('should add the charset to a textual Content-Type for a string body', () => {
      const reply = createReply();
      reply.getHeader.mockReturnValue('text/html');

      fastifyAdapter.reply(reply as any, '<p>zażółć</p>');

      expect(reply.header).toHaveBeenCalledWith(
        'Content-Type',
        'text/html; charset=utf-8',
      );
    });

    it.each([
      'text/html; charset=latin1',
      'text/html; Charset=latin1',
      'html',
      'application/pdf',
    ])('should keep the "%s" Content-Type of a string body', type => {
      const reply = createReply();
      reply.getHeader.mockReturnValue(type);

      fastifyAdapter.reply(reply as any, '<p>abc</p>');

      expect(reply.header).not.toHaveBeenCalled();
    });

    it('should add the charset to a text error body with a non-JSON content type', () => {
      const reply = createReply();
      reply.getHeader.mockReturnValue('text/csv');

      fastifyAdapter.reply(reply as any, '<h1>Not found</h1>', 404);

      expect(reply.header).toHaveBeenCalledWith(
        'Content-Type',
        'text/csv; charset=utf-8',
      );
    });

    it.each([
      ['an ArrayBuffer', () => new Uint8Array([0x00, 0xff, 0x10, 0x80]).buffer],
      [
        'a SharedArrayBuffer',
        () => {
          const body = new SharedArrayBuffer(4);
          new Uint8Array(body).set([0x00, 0xff, 0x10, 0x80]);
          return body;
        },
      ],
    ])('should send %s as binary data', async (_, createBody) => {
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
        fastifyAdapter.reply(reply, createBody());
      });

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.rawPayload).toEqual(Buffer.from([0x00, 0xff, 0x10, 0x80]));
      await fastifyAdapter.close();
    });

    it('should answer a custom error body with its status on a route with a non-JSON content type', async () => {
      vi.spyOn(Logger, 'warn').mockImplementation(() => {});
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
        reply.header('Content-Type', 'text/csv');
        // e.g. the response of `new NotFoundException({ code, message })`
        fastifyAdapter.reply(reply, { code: 'REPORT_NOT_FOUND' }, 404);
      });

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ code: 'REPORT_NOT_FOUND' });
      await fastifyAdapter.close();
    });

    it('should keep the content type of an error body sent through a reply serializer', async () => {
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
        reply.header('Content-Type', 'text/csv');
        reply.serializer((payload: any) => Object.values(payload).join(','));
        fastifyAdapter.reply(reply, { code: 'REPORT_NOT_FOUND' }, 404);
      });

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

      expect(res.statusCode).toBe(404);
      expect(res.headers['content-type']).toBe('text/csv');
      expect(res.body).toBe('REPORT_NOT_FOUND');
      await fastifyAdapter.close();
    });

    // e.g. `new UnauthorizedException(err)`, whose response is `err`. On the
    // raw response middleware gets, Fastify's reply has no error handler.
    it.each([
      ['a raw response', true],
      ['a reply', false],
    ])(
      'should send the standard body of the status for an Error body on %s',
      async (_, raw) => {
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          const error = Object.assign(new Error('invalid signature'), {
            config: { headers: { authorization: 'Bearer secret' } },
          });
          if (raw) {
            reply.hijack();
          }
          fastifyAdapter.reply(raw ? reply.raw : reply, error, 401);
        });

        const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({
          statusCode: 401,
          message: 'Unauthorized',
        });
        await fastifyAdapter.close();
      },
    );

    it('should leave out the Content-Length of a StreamableFile when the Transfer-Encoding is set', async () => {
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
        reply.header('Transfer-Encoding', 'chunked');
        fastifyAdapter.reply(
          reply,
          new StreamableFile(Buffer.from('hello world'), { length: 11 }),
        );
      });

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

      expect(res.headers['transfer-encoding']).toBe('chunked');
      expect(res.headers['content-length']).toBeUndefined();
      expect(res.body).toBe('hello world');
      await fastifyAdapter.close();
    });

    describe('with a 205 status code', () => {
      afterEach(() => fastifyAdapter.close());

      it.each([
        ['a string', () => 'hello world'],
        ['an object', () => ({ message: 'hello world' })],
        [
          'a StreamableFile',
          () =>
            new StreamableFile(Buffer.from('hello world'), {
              type: 'text/csv',
              length: 11,
            }),
        ],
      ])(
        'should send no body or Content-Type, and a zero Content-Length, for %s',
        async (_, createBody) => {
          fastifyAdapter.get(
            '/',
            (_req: FastifyRequest, reply: FastifyReply) => {
              reply.header('Content-Type', 'text/plain');
              fastifyAdapter.reply(reply, createBody(), 205);
            },
          );

          const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

          expect(res.statusCode).toBe(205);
          expect(res.headers['content-type']).toBeUndefined();
          expect(res.headers['content-length']).toBe('0');
          expect(res.body).toBe('');
        },
      );

      it('should destroy the stream of a StreamableFile', async () => {
        const source = new PassThrough();
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          fastifyAdapter.reply(reply, new StreamableFile(source), 205);
        });

        await fastifyAdapter.inject({ method: 'GET', url: '/' });

        expect(source.destroyed).toBe(true);
      });

      it('should send no body when the status was set on the reply before', async () => {
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          reply.status(205);
          fastifyAdapter.reply(reply, 'hello world');
        });

        const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

        expect(res.statusCode).toBe(205);
        expect(res.headers['content-length']).toBe('0');
        expect(res.body).toBe('');
      });

      it('should send no body on a raw response', async () => {
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          reply.hijack();
          fastifyAdapter.reply(reply.raw, 'hello world', 205);
        });

        const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

        expect(res.statusCode).toBe(205);
        expect(res.headers['content-length']).toBe('0');
        expect(res.body).toBe('');
      });
    });

    describe('with a 304 status code and a StreamableFile', () => {
      afterEach(() => fastifyAdapter.close());

      it('should answer without reading the stream, and destroy it', async () => {
        // A stream that never ends: Fastify would wait for it to end
        const source = new PassThrough();
        source.write('hello world');
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          fastifyAdapter.reply(
            reply,
            new StreamableFile(source, { type: 'text/csv', length: 11 }),
            304,
          );
        });

        const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });

        expect(res.statusCode).toBe(304);
        expect(res.headers['content-type']).toBeUndefined();
        expect(res.body).toBe('');
        expect(source.destroyed).toBe(true);
      });
    });

    it('should destroy the stream of a StreamableFile once the reply was sent', () => {
      // e.g. by Fastify's `handlerTimeout`: send() then drops the stream
      const reply = { ...createReply(), sent: true };
      const source = new PassThrough();

      fastifyAdapter.reply(reply as any, new StreamableFile(source));

      expect(source.destroyed).toBe(true);
    });

    it('should destroy the streams of pipelined responses when the connection closes', async () => {
      // Responses queued behind an unread one on the same connection: they
      // have no socket of their own, and may never be closed themselves
      const connection = Object.assign(new EventEmitter(), {
        destroyed: false,
      });
      const sources = Array.from({ length: 3 }, () => new PassThrough());
      for (const source of sources) {
        const reply = {
          ...createReply(),
          raw: Object.assign(new PassThrough(), {
            req: { method: 'GET', socket: connection },
          }),
        };
        fastifyAdapter.reply(reply as any, new StreamableFile(source));
        source.write('partial');
      }
      expect(connection.listenerCount('close')).toBe(1);

      connection.emit('close');

      await vi.waitFor(() =>
        expect(sources.every(source => source.destroyed)).toBe(true),
      );
    });

    // Over a socket: the response of `inject()` is not a ServerResponse
    const request = async () => {
      if (!fastifyAdapter.getHttpServer().listening) {
        await fastifyAdapter
          .getInstance()
          .listen({ port: 0, host: '127.0.0.1' });
      }
      const { port } = fastifyAdapter.getHttpServer().address() as AddressInfo;
      return new Promise<{
        clientRequest: http.ClientRequest;
        response: http.IncomingMessage;
      }>((resolve, reject) => {
        const clientRequest = http
          .get({ host: '127.0.0.1', port, path: '/' }, response =>
            resolve({ clientRequest, response }),
          )
          .on('error', reject);
      });
    };
    const readBody = (response: http.IncomingMessage) =>
      new Promise<string>((resolve, reject) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => (body += chunk));
        response.on('end', () => resolve(body));
        response.on('error', reject);
      });

    describe('for a StreamableFile in object mode', () => {
      let file: StreamableFile;
      let write: ReturnType<typeof vi.spyOn>;
      const errorLogger = vi.fn();

      beforeEach(() => {
        errorLogger.mockReset();
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          write = vi.spyOn(reply.raw, 'write');
          fastifyAdapter.reply(reply, file);
        });
      });

      afterEach(() => fastifyAdapter.close());

      const serve = (source: Readable) => {
        file = new StreamableFile(source).setErrorLogger(errorLogger);
        return request();
      };
      const waitForClose = async (response: http.IncomingMessage) => {
        response.on('error', () => {});
        response.resume();
        if (!response.closed) {
          await new Promise(resolve => response.once('close', resolve));
        }
      };
      const expectChunkError = () => {
        expect(errorLogger).toHaveBeenCalledOnce();
        expect(errorLogger).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'TypeError',
            message: expect.stringContaining(
              'A StreamableFile can only send string and Uint8Array chunks',
            ),
          }),
        );
      };

      it('should send the strings and bytes it emits', async () => {
        const { response } = await serve(
          Readable.from([
            '',
            'first ',
            Buffer.from('second '),
            new Uint8Array([116, 104, 105, 114, 100]),
          ]),
        );

        expect(response.statusCode).toBe(200);
        expect(await readBody(response)).toBe('first second third');
        expect(write.mock.calls[0][0]).toBe('');
      });

      it('should end the response for a source that has already ended', async () => {
        const source = Readable.from([]);
        source.resume();
        await new Promise(resolve => source.once('end', resolve));

        const { response } = await serve(source);

        expect(response.statusCode).toBe(200);
        expect(await readBody(response)).toBe('');
      });

      it.each([
        ['an object', { id: 1 }],
        ['an array', ['a', 'b']],
        ['a number', 42],
      ])(
        'should fail the stream on %s without writing it',
        async (_, chunk) => {
          // The chunk first, last and in between
          const sources = [
            () => Readable.from([chunk]),
            () => Readable.from(['first', chunk]),
            () => Readable.from(['first', chunk, 'last']),
          ];
          for (const createSource of sources) {
            errorLogger.mockReset();
            const source = createSource();

            const { response } = await serve(source);
            await waitForClose(response);

            expect(response.complete && response.statusCode === 200).toBe(
              false,
            );
            expectChunkError();
            expect(write).not.toHaveBeenCalledWith(chunk, expect.anything());
            expect(write).not.toHaveBeenCalledWith(chunk);
            expect(source.destroyed).toBe(true);
          }
        },
      );

      it('should answer 400 for such a chunk before any data', async () => {
        const { response } = await serve(Readable.from([{ id: 1 }]));

        expect(response.statusCode).toBe(400);
        await readBody(response);
        expectChunkError();
        // As an HttpException with the standard body of the status
        const [err] = errorLogger.mock.calls[0];
        const exception = fastifyAdapter.mapException(err) as HttpException;
        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.getStatus()).toBe(400);
        expect(exception.getResponse()).toBe('Bad Request');
      });

      it('should log what the error logger of the file throws for such a chunk', async () => {
        const loggerError = new Error('logger failed');
        errorLogger.mockImplementation(() => {
          throw loggerError;
        });
        const logger = vi
          .spyOn((fastifyAdapter as any).logger, 'error')
          .mockImplementation(() => {});

        const { response } = await serve(Readable.from([{ id: 1 }]));

        expect(response.statusCode).toBe(400);
        await readBody(response);
        expect(logger).toHaveBeenCalledWith(loggerError);
      });

      it('should abort the response for such a chunk after some data', async () => {
        const source = new PassThrough({ objectMode: true });
        source.write('first');

        const { response } = await serve(source);
        await new Promise(resolve => response.once('data', resolve));
        source.write({ id: 1 });
        await waitForClose(response);

        expect(response.complete).toBe(false);
        expectChunkError();
        expect(source.destroyed).toBe(true);
      });

      it('should abort the response when the source fails after some data', async () => {
        const source = new PassThrough({ objectMode: true });
        source.write('first');

        const { response } = await serve(source);
        await new Promise(resolve => response.once('data', resolve));
        source.destroy(new Error('EIO'));
        await waitForClose(response);

        expect(response.complete).toBe(false);
      });

      it('should destroy the source when the client goes away', async () => {
        const source = new PassThrough({ objectMode: true });
        source.write('first');

        const { clientRequest, response } = await serve(source);
        await new Promise(resolve => response.once('data', resolve));
        clientRequest.destroy();

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
      });
    });

    // e.g. the response middleware gets, and the exception filters of its
    // errors
    describe('for a StreamableFile on a raw response', () => {
      let source: PassThrough;
      let afterReply: () => void;

      beforeEach(() => {
        source = new PassThrough();
        afterReply = () => {};
        fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
          reply.hijack();
          fastifyAdapter.reply(
            reply.raw,
            new StreamableFile(source, { type: 'image/png' }),
          );
          afterReply();
        });
      });

      afterEach(() => fastifyAdapter.close());

      it('should answer a stream that fails before any data with the error handler of the instance', async () => {
        const error = new Error('ENOENT');
        const errorHandler = vi.fn((_err, _req, reply: FastifyReply) => {
          reply.code(503).type('text/plain').send('handled');
        });
        fastifyAdapter.setErrorHandler(errorHandler);
        afterReply = () => source.destroy(error);

        const { response } = await request();

        expect(response.statusCode).toBe(503);
        expect(await readBody(response)).toBe('handled');
        expect(errorHandler).toHaveBeenCalledWith(
          error,
          expect.anything(),
          expect.anything(),
        );
      });

      it('should abort the response when the stream fails after some data', async () => {
        source.write('first');

        const { response } = await request();
        await new Promise(resolve => response.once('data', resolve));
        source.destroy(new Error('EIO'));
        response.on('error', () => {});
        await new Promise(resolve => response.once('close', resolve));

        expect(response.complete).toBe(false);
      });

      it('should destroy the stream when the client goes away', async () => {
        source.write('first');

        const { clientRequest, response } = await request();
        await new Promise(resolve => response.once('data', resolve));
        clientRequest.destroy();

        await vi.waitFor(() => expect(source.destroyed).toBe(true));
      });
    });
  });

  describe('mapException', () => {
    it('should map FastifyError with status code to HttpException', () => {
      const FastifyErrorCls = createError(
        'FST_ERR_CTP_INVALID_MEDIA_TYPE',
        'Unsupported Media Type: %s',
        415,
      );
      const error = new FastifyErrorCls();

      const result = fastifyAdapter.mapException(error) as HttpException;

      expect(result).toBeInstanceOf(HttpException);
      expect(result.message).toBe(error.message);
      expect(result.getStatus()).toBe(415);
      expect(result.cause).toBe(error);
    });

    it('should not map FastifyError without user status code (500 by default)', () => {
      const FastifyErrorCls = createError(
        'FST_WITHOUT_STATUS_CODE',
        'Error without status code',
      );
      const error = new FastifyErrorCls();

      expect(fastifyAdapter.mapException(error)).toBe(error);
    });

    it.each([500, 503])(
      'should not map FastifyError with status %i',
      status => {
        const FastifyErrorCls = createError(
          'FST_ERR_TEST',
          'internal detail',
          status,
        );
        const error = new FastifyErrorCls();

        expect(fastifyAdapter.mapException(error)).toBe(error);
      },
    );

    it('should return error if it is not FastifyError', () => {
      const error = new Error('Test error');
      const result = fastifyAdapter.mapException(error);
      expect(result).toBe(error);
    });

    it('should map an http-errors error to an HttpException', () => {
      const error = createHttpError(413, 'request entity too large');
      const result = fastifyAdapter.mapException(error) as HttpException;
      expect(result).toBeInstanceOf(HttpException);
      expect(result.getStatus()).toBe(413);
      expect(result.getResponse()).toBe('request entity too large');
      expect(result.cause).toBe(error);
    });

    it('should not expose the message of an http-errors error with expose: false', () => {
      const error = createHttpError(404, 'internal detail', { expose: false });
      const result = fastifyAdapter.mapException(error) as HttpException;
      expect(result.getStatus()).toBe(404);
      expect(result.getResponse()).toBe('Not Found');
    });

    it.each([500, 503])(
      'should not map an http-errors error with status %i',
      status => {
        const error = createHttpError(status, 'internal detail');
        expect(fastifyAdapter.mapException(error)).toBe(error);
      },
    );

    it('should not map an error that only carries a status code', () => {
      const error = Object.assign(new Error('Test error'), { statusCode: 400 });
      expect(fastifyAdapter.mapException(error)).toBe(error);
    });

    it('should not map an "aborted" error without a status code', () => {
      const error = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
      expect(fastifyAdapter.mapException(error)).toBe(error);
    });
  });

  describe('isHeadersSent', () => {
    it('should report headers written to the raw response as sent', async () => {
      let headersSent: Record<string, boolean> | undefined;
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.writeHead(200);
        headersSent = {
          reply: fastifyAdapter.isHeadersSent(reply),
          // Nest middleware receives the raw response instead of the reply.
          raw: fastifyAdapter.isHeadersSent(reply.raw),
        };
        reply.raw.end();
      });

      await fastifyAdapter.getInstance().ready();
      await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(headersSent).toEqual({ reply: true, raw: true });
      await fastifyAdapter.close();
    });
  });

  describe('end', () => {
    it('should end a raw response whose headers were already sent', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.writeHead(200);
        // Nest middleware receives the raw response instead of the reply.
        fastifyAdapter.end(reply.raw, 'partial');
      });

      await fastifyAdapter.getInstance().ready();
      const response = await fastifyAdapter.inject({
        method: 'GET',
        url: '/p',
      });

      expect(response.payload).toBe('partial');
      await fastifyAdapter.close();
    });
  });

  describe('redirect', () => {
    afterEach(() => fastifyAdapter.close());

    it('should redirect a raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        // Nest middleware, and the exception filters of its errors, receive
        // the raw response instead of the reply.
        fastifyAdapter.redirect(reply.raw, 301, '/target');
      });

      await fastifyAdapter.getInstance().ready();
      const response = await fastifyAdapter.inject({
        method: 'GET',
        url: '/p',
      });

      expect(response.statusCode).toBe(301);
      expect(response.headers.location).toBe('/target');
    });

    it('should redirect a raw response with 302 when no status code is given', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.redirect(reply.raw, undefined!, '/target');
      });

      await fastifyAdapter.getInstance().ready();
      const response = await fastifyAdapter.inject({
        method: 'GET',
        url: '/p',
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe('/target');
    });
  });

  describe('render', () => {
    afterEach(() => fastifyAdapter.close());

    describe('with a "view" reply decorator', () => {
      beforeEach(() => {
        fastifyAdapter.initHttpServer();
        // Renders and sends like the one @fastify/view registers
        fastifyAdapter
          .getInstance()
          .decorateReply(
            'view',
            async function (this: FastifyReply, view: string, data: any) {
              try {
                if (!data.message) {
                  throw new Error('Missing message');
                }
                if (!this.getHeader('Content-Type')) {
                  this.header('Content-Type', 'text/html; charset=utf-8');
                }
                this.send(`<${view}>${data.message}`);
              } catch (err) {
                this.send(err);
              }
              return this;
            },
          );
      });

      it('should render a view on a raw response', async () => {
        fastifyAdapter.get('/p', (_req, reply) => {
          // Nest middleware, and the exception filters of its errors, receive
          // the raw response instead of the reply.
          fastifyAdapter.status(reply.raw, 401);
          void fastifyAdapter.render(reply.raw, 'h1', {
            message: 'Sign in first',
          });
        });

        await fastifyAdapter.getInstance().ready();
        const response = await fastifyAdapter.inject({
          method: 'GET',
          url: '/p',
        });

        expect(response.statusCode).toBe(401);
        expect(response.headers['content-type']).toBe(
          'text/html; charset=utf-8',
        );
        expect(response.body).toBe('<h1>Sign in first');
      });

      it('should pass a view that fails to render on a raw response to the error handler', async () => {
        const errorHandler = vi.fn((err: Error, _req, reply: FastifyReply) => {
          reply.code(500).send(err.message);
        });
        fastifyAdapter.setErrorHandler(errorHandler);
        fastifyAdapter.get('/p', (_req, reply) => {
          void fastifyAdapter.render(reply.raw, 'h1', {});
        });

        await fastifyAdapter.getInstance().ready();
        const response = await fastifyAdapter.inject({
          method: 'GET',
          url: '/p',
        });

        expect(response.statusCode).toBe(500);
        expect(response.body).toBe('Missing message');
        expect(errorHandler).toHaveBeenCalledOnce();
      });

      it('should render a view on a reply', async () => {
        fastifyAdapter.get('/p', (_req, reply) =>
          fastifyAdapter.render(reply, 'h1', { message: 'Hello' }),
        );

        await fastifyAdapter.getInstance().ready();
        const response = await fastifyAdapter.inject({
          method: 'GET',
          url: '/p',
        });

        expect(response.statusCode).toBe(200);
        expect(response.body).toBe('<h1>Hello');
      });
    });

    describe('with @fastify/view', () => {
      // The part of the handlebars API @fastify/view calls
      const handlebars = {
        compile: (source: string) => (data: Record<string, string>) =>
          source.replace('{{message}}', data.message),
        registerPartial: () => {},
      };
      let templates: string;

      beforeEach(() => {
        templates = mkdtempSync(join(tmpdir(), 'nest-fastify-view-'));
        writeFileSync(join(templates, 'page.hbs'), '<h1>{{message}}</h1>');
      });

      afterEach(() => rmSync(templates, { recursive: true, force: true }));

      it('should render a view on a raw response with the charset of the view engine', async () => {
        fastifyAdapter.initHttpServer();
        // Its handlebars renderer reads the route options of the request,
        // which a raw response has no route for
        await fastifyAdapter.setViewEngine({
          engine: { handlebars },
          templates,
          charset: 'iso-8859-1',
        });
        fastifyAdapter.get('/p', (_req, reply) => {
          fastifyAdapter.status(reply.raw, 401);
          void fastifyAdapter.render(reply.raw, 'page', {
            message: 'Sign in first',
          });
        });

        await fastifyAdapter.getInstance().ready();
        const response = await fastifyAdapter.inject({
          method: 'GET',
          url: '/p',
        });

        expect(response.statusCode).toBe(401);
        expect(response.headers['content-type']).toBe(
          'text/html; charset=iso-8859-1',
        );
        expect(response.body).toBe('<h1>Sign in first</h1>');
      });
    });
  });

  describe('setViewEngine', () => {
    it('should print why it exits for a string argument when logs are buffered', () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exited');
      });
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      Logger.attachBuffer();

      try {
        expect(() => fastifyAdapter.setViewEngine('hbs')).toThrow('exited');
      } finally {
        Logger.detachBuffer();
      }

      expect(stderrSpy).toHaveBeenCalledWith(
        expect.stringContaining("doesn't support a string argument"),
      );
      expect(stderrSpy).toHaveBeenCalledBefore(exitSpy);
    });
  });

  describe('appendHeader', () => {
    it('should append to an existing header instead of overwriting it', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'x-a', '1');
        fastifyAdapter.appendHeader(reply, 'x-a', '2');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'x-a'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['1', '2']);
      await fastifyAdapter.close();
    });

    it('should append after setHeader', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.setHeader(reply, 'x-a', '1');
        fastifyAdapter.appendHeader(reply, 'x-a', '2');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'x-a'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['1', '2']);
      await fastifyAdapter.close();
    });

    it('should append when header names differ only by case', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'X-A', '1');
        fastifyAdapter.appendHeader(reply, 'x-a', '2');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'X-A'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['1', '2']);
      await fastifyAdapter.close();
    });

    it('should append more than two values', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'x-a', '1');
        fastifyAdapter.appendHeader(reply, 'x-a', '2');
        fastifyAdapter.appendHeader(reply, 'x-a', '3');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'x-a'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['1', '2', '3']);
      await fastifyAdapter.close();
    });

    it('should still append set-cookie values', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'a=1');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'b=2');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'set-cookie'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['a=1', 'b=2']);
      await fastifyAdapter.close();
    });

    it('should not duplicate set-cookie when appending a third value', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'a=1');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'b=2');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'c=3');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply, 'set-cookie'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['a=1', 'b=2', 'c=3']);
      await fastifyAdapter.close();
    });

    it('should keep a set-cookie value when it is already on the raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', 'session=abc');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'theme=dark');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual(['session=abc', 'theme=dark']);
      await fastifyAdapter.close();
    });

    it('should not duplicate a raw set-cookie value when appending twice', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', 'session=abc');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'a=1');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'b=2');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual(['session=abc', 'a=1', 'b=2']);
      await fastifyAdapter.close();
    });

    it('should keep a raw set-cookie value when a later reply.header() call adds a cookie', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', 'session=abc');
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'theme=dark');
        reply.header('set-cookie', 'late=1');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual([
        'session=abc',
        'theme=dark',
        'late=1',
      ]);
      await fastifyAdapter.close();
    });

    it('should not let a later reply.header() call change the raw set-cookie header', async () => {
      fastifyAdapter.initHttpServer();
      let rawSetCookie: unknown;
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'a=1');
        reply.header('set-cookie', 'b=2');
        rawSetCookie = reply.raw.getHeader('set-cookie');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(rawSetCookie).toEqual(['a=1']);
      await fastifyAdapter.close();
    });

    it('should return the reply when appending set-cookie', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        const returned = fastifyAdapter.appendHeader(
          reply,
          'set-cookie',
          'theme=dark',
        );
        fastifyAdapter.reply(reply, { isReply: returned === reply });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).isReply).toBe(true);
      await fastifyAdapter.close();
    });

    it('should keep both set-cookie values when the reply is hijacked and written through the raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', 'session=abc');
        fastifyAdapter.appendHeader(reply, 'Set-Cookie', 'theme=dark');
        reply.hijack();
        reply.raw.end();
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual(['session=abc', 'theme=dark']);
      await fastifyAdapter.close();
    });

    it('should not throw when appending set-cookie after the raw headers were sent', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', 'session=abc');
        reply.hijack();
        reply.raw.writeHead(200);
        fastifyAdapter.appendHeader(reply, 'set-cookie', 'theme=dark');
        reply.raw.end('done');
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.body).toBe('done');
      expect(res.headers['set-cookie']).toBe('session=abc');
      await fastifyAdapter.close();
    });
  });

  describe('header helpers on the raw response', () => {
    it('should set and append a header when given the raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.setHeader(reply.raw, 'x-a', '1');
        fastifyAdapter.appendHeader(reply.raw, 'x-a', '2');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply.raw, 'x-a'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['1', '2']);
      expect(res.headers['x-a']).toEqual(['1', '2']);
      await fastifyAdapter.close();
    });

    it('should append set-cookie values when given the raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        fastifyAdapter.appendHeader(reply.raw, 'set-cookie', 'a=1');
        fastifyAdapter.appendHeader(reply.raw, 'set-cookie', 'b=2');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual(['a=1', 'b=2']);
      await fastifyAdapter.close();
    });

    it('should append to a header that is already an array on the raw response', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('set-cookie', ['a=1', 'b=2']);
        fastifyAdapter.appendHeader(reply.raw, 'set-cookie', 'c=3');
        fastifyAdapter.reply(reply, {});
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(res.headers['set-cookie']).toEqual(['a=1', 'b=2', 'c=3']);
      await fastifyAdapter.close();
    });

    it('should append to a number header on the raw response as strings', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.get('/p', (_req, reply) => {
        reply.raw.setHeader('x-n', 5);
        fastifyAdapter.appendHeader(reply.raw, 'x-n', '6');
        fastifyAdapter.reply(reply, {
          got: fastifyAdapter.getHeader(reply.raw, 'x-n'),
        });
      });

      await fastifyAdapter.getInstance().ready();
      const res = await fastifyAdapter.inject({ method: 'GET', url: '/p' });

      expect(JSON.parse(res.body).got).toEqual(['5', '6']);
      await fastifyAdapter.close();
    });
  });

  describe('hasRouteConstraints', () => {
    it('should tell whether a handler carries route constraints', () => {
      const constrained = () => {};
      Reflect.defineMetadata(
        FASTIFY_ROUTE_CONSTRAINTS_METADATA,
        { host: 'admin.example.com' },
        constrained,
      );

      expect(fastifyAdapter.hasRouteConstraints(constrained)).toBe(true);
      expect(fastifyAdapter.hasRouteConstraints(() => {})).toBe(false);
    });
  });

  describe('getRouteMatchingOptions', () => {
    it.each([
      {
        source: 'the defaults',
        createAdapter: () => new FastifyAdapter(),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: '"routerOptions"',
        createAdapter: () =>
          new FastifyAdapter({
            routerOptions: { caseSensitive: false, ignoreTrailingSlash: true },
          }),
        expected: {
          caseSensitive: false,
          ignoreTrailingSlash: true,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the top-level router options',
        createAdapter: () =>
          new FastifyAdapter({
            caseSensitive: false,
            ignoreTrailingSlash: true,
          }),
        expected: {
          caseSensitive: false,
          ignoreTrailingSlash: true,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'an instance created without "routerOptions"',
        createAdapter: () => new FastifyAdapter(fastify()),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the top-level router options of an instance',
        createAdapter: () =>
          new FastifyAdapter(
            fastify({ caseSensitive: false, ignoreTrailingSlash: true }),
          ),
        expected: {
          caseSensitive: false,
          ignoreTrailingSlash: true,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the "maxParamLength" of "routerOptions"',
        createAdapter: () =>
          new FastifyAdapter({
            maxParamLength: 50,
            routerOptions: { maxParamLength: 200 },
          }),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 200,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the top-level "maxParamLength" of an instance',
        createAdapter: () =>
          new FastifyAdapter(fastify({ maxParamLength: 50 })),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 50,
          useSemicolonDelimiter: false,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the "useSemicolonDelimiter" router option',
        createAdapter: () =>
          new FastifyAdapter({
            routerOptions: { useSemicolonDelimiter: true },
          }),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: true,
          caseSensitiveParamSuffix: true,
        },
      },
      {
        source: 'the top-level "useSemicolonDelimiter" of an instance',
        createAdapter: () =>
          new FastifyAdapter(fastify({ useSemicolonDelimiter: true })),
        expected: {
          caseSensitive: true,
          ignoreTrailingSlash: false,
          removesTrailingSlash: true,
          maxParamLength: 100,
          useSemicolonDelimiter: true,
          caseSensitiveParamSuffix: true,
        },
      },
    ])('should follow $source', ({ createAdapter, expected }) => {
      expect(createAdapter().getRouteMatchingOptions()).toEqual(expected);
    });
  });

  describe('createMiddlewareFactory', () => {
    it('should run middleware on an instance created without "routerOptions"', async () => {
      const adapter = new FastifyAdapter(fastify());
      const middleware = vi.fn((_req, _res, next: Function) => next());
      const register = await adapter.createMiddlewareFactory(RequestMethod.ALL);
      register('/cats', middleware);
      adapter.get('/cats', () => 'cats');

      const res = await adapter.inject({ method: 'GET', url: '/cats' });

      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('cats');
      expect(middleware).toHaveBeenCalledOnce();
      await adapter.close();
    });

    // The router decodes the reserved characters of a segment before it
    // matches the text that follows a parameter there, and stores "%" as "%25"
    describe('with a reserved character in the text of the path', () => {
      it.each([
        ['/avatars/:user-avatar@2x.png', '/avatars/alice-avatar@2x.png'],
        ['/avatars/:user-avatar@2x.png', '/avatars/alice-avatar%402x.png'],
        ['/skus/:sku-color=:color', '/skus/42-color%3Dred'],
        ['/discounts/100%', '/discounts/100%25'],
        ['/discounts/:id-100%', '/discounts/5-100%2525'],
      ])(
        'should run the middleware of "%s" for "%s"',
        async (path, requestPath) => {
          const adapter = new FastifyAdapter();
          let urls: { url: string; originalUrl: string } | undefined;
          const middleware = vi.fn((req, _res, next: Function) => {
            urls = { url: req.url, originalUrl: req.originalUrl };
            next();
          });
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.GET,
          );
          register(path, middleware);
          adapter.get(path, () => 'route');

          const url = `${requestPath}?size=2`;
          const res = await adapter.inject({ method: 'GET', url });

          expect(res.body).toBe('route');
          expect(middleware).toHaveBeenCalledOnce();
          expect(urls).toEqual({ url: '/?size=2', originalUrl: url });
          await adapter.close();
        },
      );

      it('should run the middleware on a case-insensitive router', async () => {
        const adapter = new FastifyAdapter({
          routerOptions: { caseSensitive: false },
        });
        const middleware = vi.fn((_req, _res, next: Function) => next());
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.GET,
        );
        register('/Avatars/:user-avatar@2x.png', middleware);
        adapter.get('/Avatars/:user-avatar@2x.png', () => 'route');

        const res = await adapter.inject({
          method: 'GET',
          url: '/AVATARS/alice-avatar%402x.png',
        });

        expect(res.body).toBe('route');
        expect(middleware).toHaveBeenCalledOnce();
        await adapter.close();
      });

      it.each([
        [
          '/avatars/:user-avatar@2x.png',
          '/avatars/:user',
          '/avatars/alice-avatar%403x.png',
        ],
        // The text of a segment without a parameter is compared as it is
        ['/users/@me', '/users/:id', '/users/%40me'],
        ['/users/:id/@me', '/users/:id/:name', '/users/1/%40me'],
      ])(
        'should not run the middleware of "%s" for the route "%s"',
        async (path, routePath, url) => {
          const adapter = new FastifyAdapter();
          const middleware = vi.fn((_req, _res, next: Function) => next());
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.GET,
          );
          register(path, middleware);
          adapter.get(path, () => 'guarded');
          adapter.get(routePath, () => 'route');

          const res = await adapter.inject({ method: 'GET', url });

          expect(res.body).toBe('route');
          expect(middleware).not.toHaveBeenCalled();
          await adapter.close();
        },
      );
    });

    describe('with a path that starts with an optional group', () => {
      it.each([
        ['{/:locale}/account', '/account'],
        ['{/:locale}/account', '/en/account'],
        ['{/en}/account', '/account'],
        ['{/en}/account', '/en/account'],
        ['{/*path}', '/'],
        ['{/*path}', '/account'],
      ])('should run the middleware of "%s" for "%s"', async (path, url) => {
        const adapter = new FastifyAdapter();
        const middleware = vi.fn((_req, _res, next: Function) => next());
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.GET,
        );
        register(path, middleware);
        adapter.get('/', () => 'route');
        adapter.get('/account', () => 'route');
        adapter.get('/:locale/account', () => 'route');

        const res = await adapter.inject({ method: 'GET', url });

        expect(res.body).toBe('route');
        expect(middleware).toHaveBeenCalledOnce();
        await adapter.close();
      });
    });

    // The router ends the first parameter at the last "-for-" of the
    // segment as written, so the second one may hold "-FOR-"
    describe('with text between two parameters of a segment', () => {
      it.each([
        [{}, '/invoices/17-for-acme'],
        [{}, '/invoices/17-for-x-FOR-'],
        [{}, '/invoices/17-for-x-FOR-y'],
        [{}, '/invoices/1-for-2-for-3'],
        [
          { routerOptions: { caseSensitive: false } },
          '/invoices/1-for-2-for-3',
        ],
        [{ routerOptions: { caseSensitive: false } }, '/INVOICES/17-for-acme'],
      ])(
        'should run the middleware (options: %j) for "%s"',
        async (options, url) => {
          const adapter = new FastifyAdapter(options);
          const middleware = vi.fn((_req, _res, next: Function) => next());
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.GET,
          );
          register('/invoices/:id-for-:customer', middleware);
          adapter.get('/invoices/:id-for-:customer', () => 'route');

          const res = await adapter.inject({ method: 'GET', url });

          expect(res.body).toBe('route');
          expect(middleware).toHaveBeenCalledOnce();
          await adapter.close();
        },
      );
    });

    describe('with text between two parameters on a case-insensitive router', () => {
      it('should not serve the route for a value its middleware does not match', async () => {
        const adapter = new FastifyAdapter({
          routerOptions: { caseSensitive: false },
        });
        const middleware = vi.fn((_req, _res, next: Function) => next());
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.GET,
        );
        register('/invoices/:id-for-:customer', middleware);
        adapter.get('/invoices/:id-for-:customer', () => 'route');

        const res = await adapter.inject({
          method: 'GET',
          url: '/invoices/17-for-x-FOR-',
        });

        expect(res.statusCode).toBe(404);
        expect(middleware).not.toHaveBeenCalled();
        await adapter.close();
      });
    });

    describe('on a case-insensitive router', () => {
      let adapter: FastifyAdapter;
      let urls: { url: string; originalUrl: string };
      const middleware = vi.fn((req, _res, next: Function) => {
        // middie restores "req.url" once the middleware calls "next"
        urls = { url: req.url, originalUrl: req.originalUrl };
        next();
      });

      const setUp = async (
        createAdapter: () => FastifyAdapter,
        path = '/tasks',
      ) => {
        adapter = createAdapter();
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register(path, middleware);
        adapter.get(path, () => 'tasks');
      };

      afterEach(async () => {
        middleware.mockClear();
        await adapter.close();
      });

      // "%E2%84%AA" (KELVIN SIGN) lower-cases to "k" once decoded, so the
      // router serves "/tas%E2%84%AAs" with the "/tasks" route
      it.each(['/tasks', '/TASKS', '/tas%E2%84%AAs', '/TAS%E2%84%AAS'])(
        'should run the middleware of the route for "%s"',
        async url => {
          await setUp(
            () =>
              new FastifyAdapter({ routerOptions: { caseSensitive: false } }),
          );

          const res = await adapter.inject({ method: 'GET', url });

          expect(res.body).toBe('tasks');
          expect(middleware).toHaveBeenCalledOnce();
        },
      );

      // The router lower-cases the paths of its routes with "toLowerCase()",
      // which the "i" flag of a RegExp does not follow for every letter:
      // "\u0130" lower-cases to "i\u0307", "\u1E9E" to "\u00DF" and "\u212A"
      // (KELVIN SIGN) to "k"
      it.each([
        ['/\u0130adeler', '/%C4%B0adeler'],
        ['/\u0130adeler', '/i%CC%87adeler'],
        ['/stra\u1E9Ee', '/stra%E1%BA%9Ee'],
        ['/stra\u1E9Ee', '/stra%C3%9Fe'],
        ['/tas\u212As', '/tas%E2%84%AAs'],
        ['/tas\u212As', '/tasks'],
        ['/\u0130adeler/:Id', '/i%CC%87adeler/1'],
      ])(
        'should run the middleware of the "%s" route for "%s"',
        async (path, url) => {
          await setUp(
            () =>
              new FastifyAdapter({ routerOptions: { caseSensitive: false } }),
            path,
          );

          const res = await adapter.inject({ method: 'GET', url });

          expect(res.body).toBe('tasks');
          expect(middleware).toHaveBeenCalledOnce();
        },
      );

      it('should not lower-case the path of the middleware on a case-sensitive router', async () => {
        await setUp(() => new FastifyAdapter(), '/\u0130adeler');

        const res = await adapter.inject({
          method: 'GET',
          url: '/%C4%B0adeler',
        });

        expect(res.body).toBe('tasks');
        expect(middleware).toHaveBeenCalledOnce();
      });

      it('should run the middleware of the route with the top-level "caseSensitive" option', async () => {
        await setUp(() => new FastifyAdapter({ caseSensitive: false }));

        const res = await adapter.inject({
          method: 'GET',
          url: '/tas%E2%84%AAs',
        });

        expect(res.body).toBe('tasks');
        expect(middleware).toHaveBeenCalledOnce();
      });

      it.each([
        ['case-sensitive', true],
        ['case-insensitive', false],
      ])(
        'should strip the middleware path from "req.url" on a %s router',
        async (_, caseSensitive) => {
          await setUp(
            () => new FastifyAdapter({ routerOptions: { caseSensitive } }),
          );

          await adapter.inject({ method: 'GET', url: '/tasks?done=true' });

          expect(middleware).toHaveBeenCalledOnce();
          expect(urls).toEqual({
            url: '/?done=true',
            originalUrl: '/tasks?done=true',
          });
        },
      );
    });

    // The proxies of `RouterProxy` reject when the exception layer throws
    // while it answers an error thrown by the middleware
    describe('when the middleware rejects', () => {
      const handler = vi.fn(() => 'cats');

      beforeEach(() => {
        handler.mockClear();
        fastifyAdapter.setErrorHandler((err: Error, _req, reply) =>
          reply.code(500).send(`error handler: ${err.message}`),
        );
      });

      afterEach(async () => {
        await fastifyAdapter.close();
      });

      it('should pass the rejection to the error handler', async () => {
        const register = await fastifyAdapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/cats', async () => {
          throw new Error('exception layer failed');
        });
        fastifyAdapter.get('/cats', handler);

        const res = await fastifyAdapter.inject({
          method: 'GET',
          url: '/cats',
        });

        expect(res.statusCode).toBe(500);
        expect(res.body).toBe('error handler: exception layer failed');
        expect(handler).not.toHaveBeenCalled();
      });

      it('should log a rejection that follows a call to "next"', async () => {
        const error = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
        let rejection!: Promise<void>;
        const register = await fastifyAdapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/cats', (_req: unknown, _res: unknown, next: () => void) => {
          next();
          rejection = Promise.reject(new Error('exception layer failed'));
          return rejection;
        });
        fastifyAdapter.get('/cats', handler);

        const res = await fastifyAdapter.inject({
          method: 'GET',
          url: '/cats',
        });
        await rejection.catch(() => {});

        expect(res.statusCode).toBe(200);
        expect(res.body).toBe('cats');
        expect(error).toHaveBeenCalledOnce();
      });
    });

    // `NestFactory.create()` calls `init()`, which registers middie, and
    // `app.init()` registers Nest middleware once `main.ts` ran. middie gives
    // the context of a plugin registered in between a copy of the middleware
    // of the root, as it was then.
    describe('with a plugin registered with an awaited register() before', () => {
      let adapter: FastifyAdapter;
      let urls: { url: string; originalUrl: string };
      const middleware = vi.fn((req, _res, next: Function) => {
        // middie restores "req.url" once the middleware calls "next"
        urls = { url: req.url, originalUrl: req.originalUrl };
        next();
      });
      const plugin = async (instance: FastifyInstance) => {
        instance.get('/jobs', async () => 'jobs');
        await instance.register(
          async nested => {
            nested.get('/nested', async () => 'nested');
          },
          { prefix: '/nested' },
        );
      };

      beforeEach(() => {
        middleware.mockClear();
        adapter = new FastifyAdapter();
      });

      afterEach(async () => {
        await adapter.close();
      });

      it.each(['/queues/jobs', '/queues/nested/nested'])(
        'should run the middleware on "%s"',
        async url => {
          await adapter.init();
          await adapter.register(plugin, { prefix: '/queues' });
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.ALL,
          );
          register('/queues/{*path}', middleware);

          const res = await adapter.inject({ method: 'GET', url });

          expect(res.statusCode).toBe(200);
          expect(middleware).toHaveBeenCalledOnce();
        },
      );

      it('should only run the middleware for its path, and strip it from "req.url"', async () => {
        await adapter.init();
        await adapter.register(plugin, { prefix: '/queues' });
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/queues/jobs', middleware);

        await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });
        expect(middleware).not.toHaveBeenCalled();

        await adapter.inject({ method: 'GET', url: '/queues/jobs?done=true' });
        expect(middleware).toHaveBeenCalledOnce();
        expect(urls).toEqual({
          url: '/?done=true',
          originalUrl: '/queues/jobs?done=true',
        });
      });

      it('should run the middleware once on a plugin registered without await', async () => {
        await adapter.init();
        adapter.register(plugin, { prefix: '/queues' });
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/queues/{*path}', middleware);

        await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });

        expect(middleware).toHaveBeenCalledOnce();
      });

      // `Test.createNestApplication()` registers middie in `app.init()`
      it('should run the middleware once on a plugin registered before middie', async () => {
        await adapter.register(plugin, { prefix: '/queues' });
        await adapter.init();
        const register = await adapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/queues/{*path}', middleware);

        await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });

        expect(middleware).toHaveBeenCalledOnce();
      });

      // The application registers middie itself, in place of `init()`
      describe('and "skipMiddie"', () => {
        beforeEach(async () => {
          await adapter.close();
          adapter = new FastifyAdapter({ skipMiddie: true });
        });

        it.each(['/queues/jobs', '/queues/nested/nested'])(
          'should run the middleware on "%s"',
          async url => {
            await adapter.register(middie);
            await adapter.register(plugin, { prefix: '/queues' });
            const register = await adapter.createMiddlewareFactory(
              RequestMethod.ALL,
            );
            register('/queues/{*path}', middleware);

            const res = await adapter.inject({ method: 'GET', url });

            expect(res.statusCode).toBe(200);
            expect(middleware).toHaveBeenCalledOnce();
          },
        );

        it('should only run the middleware for its path, and strip it from "req.url"', async () => {
          await adapter.register(middie);
          await adapter.register(plugin, { prefix: '/queues' });
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.ALL,
          );
          register('/queues/jobs', middleware);

          await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });
          expect(middleware).not.toHaveBeenCalled();

          await adapter.inject({
            method: 'GET',
            url: '/queues/jobs?done=true',
          });
          expect(middleware).toHaveBeenCalledOnce();
          expect(urls).toEqual({
            url: '/?done=true',
            originalUrl: '/queues/jobs?done=true',
          });
        });

        it('should run the middleware once on a plugin registered without await', async () => {
          await adapter.register(middie);
          adapter.register(plugin, { prefix: '/queues' });
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.ALL,
          );
          register('/queues/{*path}', middleware);

          await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });

          expect(middleware).toHaveBeenCalledOnce();
        });

        it('should run the middleware once on a plugin registered before middie', async () => {
          await adapter.register(plugin, { prefix: '/queues' });
          await adapter.register(middie);
          const register = await adapter.createMiddlewareFactory(
            RequestMethod.ALL,
          );
          register('/queues/{*path}', middleware);

          await adapter.inject({ method: 'GET', url: '/queues/nested/nested' });

          expect(middleware).toHaveBeenCalledOnce();
        });
      });
    });
  });

  describe('empty route parameters', () => {
    beforeEach(() => {
      fastifyAdapter.setNotFoundHandler((_req, reply) =>
        reply.code(404).send('not found'),
      );
    });

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it.each([
      ['/users/:id/profile', '/users//profile'],
      ['/users/:id', '/users/'],
      ['/ranges/:from-:to', '/ranges/-b'],
      ['/ranges/:from-:to', '/ranges/a-'],
    ])(
      'should pass a request for "%s" with an empty parameter (%s) to the not-found handler',
      async (path, url) => {
        const handler = vi.fn(() => 'found');
        fastifyAdapter.get(path, handler);

        const res = await fastifyAdapter.inject({ method: 'GET', url });

        expect(res.statusCode).toBe(404);
        expect(res.body).toBe('not found');
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it('should call the handler when every route parameter has a value', async () => {
      const handler = vi.fn((req: FastifyRequest) => req.params);
      fastifyAdapter.get('/ranges/:from-:to', handler);

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: '/ranges/a-b',
      });

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ from: 'a', to: 'b' });
      expect(handler).toHaveBeenCalledOnce();
    });

    // "request.params" holds the last value of a repeated parameter name
    it.each([
      ['/projects/:id/tasks/:id', '/projects//tasks/5'],
      ['/projects/:id/tasks/:id', '/projects/1/tasks/'],
      ['/projects/:id/tasks/:id.json', '/projects//tasks/5.json'],
      ['/ranges/:id-:id', '/ranges/-b'],
      ['/files/:id/:id/*', '/files//b/c'],
    ])(
      'should pass a request for "%s" with an empty value of a repeated parameter name (%s) to the not-found handler',
      async (path, url) => {
        const handler = vi.fn(() => 'found');
        fastifyAdapter.get(path, handler);

        const res = await fastifyAdapter.inject({ method: 'GET', url });

        expect(res.statusCode).toBe(404);
        expect(res.body).toBe('not found');
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['/projects/:id/tasks/:id', '/projects/1/tasks/5?sort=asc', { id: '5' }],
      ['/ranges/:id-:id', '/ranges/a-b', { id: 'b' }],
      ['/files/:id/:id/*', '/files/a/b/', { id: 'b', '*': '' }],
      ['/files/:id/:id/*', '/files/a/b/c/d', { id: 'b', '*': 'c/d' }],
    ])(
      'should call the handler of "%s" when every value of a repeated parameter name is set (%s)',
      async (path, url, params) => {
        const handler = vi.fn((req: FastifyRequest) => req.params);
        fastifyAdapter.get(path, handler);

        const res = await fastifyAdapter.inject({ method: 'GET', url });

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual(params);
        expect(handler).toHaveBeenCalledOnce();
      },
    );

    it('should match a route with a repeated parameter name with the options of the router', async () => {
      fastifyAdapter = new FastifyAdapter({
        routerOptions: {
          caseSensitive: false,
          ignoreTrailingSlash: true,
          maxParamLength: 200,
        },
      });
      fastifyAdapter.setNotFoundHandler((_req, reply) =>
        reply.code(404).send('not found'),
      );
      const handler = vi.fn(() => 'found');
      fastifyAdapter.get('/Projects/:id/tasks/:id', handler);

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: `/PROJECTS/${'a'.repeat(150)}/tasks/5/`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('found');

      const emptyRes = await fastifyAdapter.inject({
        method: 'GET',
        url: '/projects//tasks/5/',
      });
      expect(emptyRes.statusCode).toBe(404);
      expect(handler).toHaveBeenCalledOnce();
    });

    it('should pass a request with an empty value of a repeated parameter name to the not-found handler for routes registered with all()', async () => {
      const handler = vi.fn(() => 'found');
      fastifyAdapter.all('/projects/:id/tasks/:id', handler);

      for (const method of ['GET', 'POST'] as const) {
        const res = await fastifyAdapter.inject({
          method,
          url: '/projects//tasks/5',
        });
        expect(res.statusCode).toBe(404);
      }
      expect(handler).not.toHaveBeenCalled();

      const res = await fastifyAdapter.inject({
        method: 'POST',
        url: '/projects/1/tasks/5',
      });
      expect(res.body).toBe('found');
    });

    // find-my-way ends a parameter name at "-", "." or "/" only
    describe('with a parameter name the router reads otherwise', () => {
      let warn: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      });

      it.each([
        ['/geo/:lat,:lng', '/geo/12', '/geo/1,2', 'lat,:lng'],
        ['/pkg/:name@:version', '/pkg/nest12', '/pkg/nest@12', 'name@:version'],
        ['/items/:id~x', '/items/5', '/items/5~x', 'id~x'],
      ])(
        'should only serve the requests "%s" matches as written',
        async (path, missUrl, url, name) => {
          const handler = vi.fn(() => 'found');
          fastifyAdapter.get(path, handler);

          const miss = await fastifyAdapter.inject({
            method: 'GET',
            url: missUrl,
          });
          const res = await fastifyAdapter.inject({ method: 'GET', url });

          expect(miss.statusCode).toBe(404);
          expect(res.statusCode).toBe(200);
          expect(handler).toHaveBeenCalledOnce();
          expect(warn).toHaveBeenCalledOnce();
          expect(warn.mock.calls[0][0]).toContain(`":${name}"`);
        },
      );

      it.each(['/files/:name.:ext', '/ranges/:from-:to', '/a::b/:id'])(
        'should not log anything for "%s"',
        path => {
          fastifyAdapter.get(path, () => 'found');

          expect(warn).not.toHaveBeenCalled();
        },
      );
    });

    // Only paths in the syntax of path-to-regexp can have middleware: no
    // route-bound middleware can be registered for these
    it.each([
      '/projects/:id/tasks/:id?',
      '/projects/:id/tasks/:id(^\\d+$)',
      '/a::b/:id/:id',
    ])(
      'should not register middleware for a path in the syntax of find-my-way only (%s)',
      async path => {
        vi.spyOn(LegacyRouteConverter, 'printError').mockImplementation(
          () => {},
        );
        const register = await fastifyAdapter.createMiddlewareFactory(
          RequestMethod.GET,
        );

        expect(() => register(path, () => {})).toThrow(TypeError);
      },
    );

    it('should call the handler for an empty wildcard', async () => {
      const handler = vi.fn(() => 'found');
      fastifyAdapter.get('/files/*', handler);

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: '/files/',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('found');
    });

    it('should pass a request with an empty parameter to the not-found handler for versioned routes registered with all()', async () => {
      const handler = vi.fn(() => 'found');
      fastifyAdapter.all(
        '/actions/:id/run',
        fastifyAdapter.applyVersionFilter(handler, '1', {
          type: VersioningType.HEADER,
          header: 'X-API-Version',
        }),
      );
      const headers = { 'x-api-version': '1' };

      for (const method of ['GET', 'POST'] as const) {
        const res = await fastifyAdapter.inject({
          method,
          url: '/actions//run',
          headers,
        });
        expect(res.statusCode).toBe(404);
      }
      expect(handler).not.toHaveBeenCalled();

      const res = await fastifyAdapter.inject({
        method: 'POST',
        url: '/actions/1/run',
        headers,
      });
      expect(res.body).toBe('found');
    });

    it('should pass a request with an empty parameter to the not-found handler for routes registered with all()', async () => {
      const handler = vi.fn(() => 'found');
      fastifyAdapter.all('/actions/:id/run', handler);

      for (const method of ['GET', 'POST'] as const) {
        const res = await fastifyAdapter.inject({
          method,
          url: '/actions//run',
        });
        expect(res.statusCode).toBe(404);
      }
      expect(handler).not.toHaveBeenCalled();

      const res = await fastifyAdapter.inject({
        method: 'POST',
        url: '/actions/1/run',
      });
      expect(res.body).toBe('found');
    });

    it('should keep the name of the route handler', () => {
      const names: string[] = [];
      fastifyAdapter
        .getInstance()
        .addHook('onRoute', route => names.push(route.handler.name));
      const handler = () => 'found';
      Object.defineProperty(handler, 'name', {
        value: 'UsersController.findOne',
      });

      fastifyAdapter.get('/users/:id', handler);

      expect(names).toEqual([
        'UsersController.findOne',
        'UsersController.findOne',
      ]);
    });
  });

  describe('request targets', () => {
    const handler = vi.fn(() => 'found');
    const middleware = vi.fn((_req, _res, next: Function) => next());

    /**
     * "light-my-request" always sends an origin-form request target, so the
     * target is set on the request before it reaches the router.
     */
    const injectRequestTarget = async (method: string, target: string) => {
      const instance = fastifyAdapter.getInstance();
      await instance.ready();
      return inject(
        (req, res) => {
          req.url = target;
          instance.routing(req as any, res as any);
        },
        { method: method as any, url: '/' },
      );
    };

    beforeEach(async () => {
      handler.mockClear();
      middleware.mockClear();
      fastifyAdapter.setNotFoundHandler((_req, reply) =>
        reply.code(404).send('not found'),
      );
      const register = await fastifyAdapter.createMiddlewareFactory(
        RequestMethod.ALL,
      );
      register('/users', middleware);
      fastifyAdapter.get('/users', handler);
      fastifyAdapter.options('/', handler);
    });

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it.each([
      '/users',
      'http://localhost/users',
      'HTTPS://localhost/users',
      'http://localhost/users?a=/b',
    ])('should run the middleware and the route for "%s"', async target => {
      const res = await injectRequestTarget('GET', target);

      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('found');
      expect(middleware).toHaveBeenCalledOnce();
    });

    // "find-my-way" < 9.10.2 routes these as "/users" (see the not-found
    // handling of `isRoutableRequestTarget()`), later versions reject them
    it.each(['*users', 'users', 'ftp://localhost/users'])(
      'should not run the route or its middleware for "%s"',
      async target => {
        const res = await injectRequestTarget('GET', target);

        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body)).toMatchObject({ code: 'FST_ERR_BAD_URL' });
        expect(handler).not.toHaveBeenCalled();
        expect(middleware).not.toHaveBeenCalled();
      },
    );

    // "find-my-way" < 9.9.0 routes these as "/users", later versions as "/"
    it.each([
      'http://localhost?a/users',
      'https://localhost??a/users',
      'http://user@localhost?/users',
    ])(
      'should pass a request for "%s", whose query precedes a "/", to the not-found handler',
      async target => {
        fastifyAdapter.get('/', handler);

        const res = await injectRequestTarget('GET', target);

        expect(res.statusCode).toBe(404);
        expect(res.body).toBe('not found');
        expect(handler).not.toHaveBeenCalled();
        expect(middleware).not.toHaveBeenCalled();
      },
    );

    it('should route an absolute-form request target with a query and no path as "/"', async () => {
      fastifyAdapter.get('/', handler);

      const res = await injectRequestTarget('GET', 'http://localhost?a=b');

      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('found');
      expect(middleware).not.toHaveBeenCalled();
    });

    it('should pass "OPTIONS *" to the not-found handler rather than to the "OPTIONS /" route', async () => {
      const res = await injectRequestTarget('OPTIONS', '*');

      expect(res.statusCode).toBe(404);
      expect(res.body).toBe('not found');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should pass a request the router did not match to the not-found handler', async () => {
      const warn = vi.spyOn(fastifyAdapter.getInstance().log, 'warn');

      // Routed as "/", which has no GET route
      const res = await injectRequestTarget('GET', '*');

      expect(res.statusCode).toBe(404);
      expect(res.body).toBe('not found');
      expect(handler).not.toHaveBeenCalled();
      expect(middleware).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('should set the headers of the security hook on the response', async () => {
      fastifyAdapter.registerSecurityHook((_req, res) => {
        res.setHeader('x-content-type-options', 'nosniff');
        return undefined;
      });

      const res = await injectRequestTarget('OPTIONS', '*');

      expect(res.statusCode).toBe(404);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });

  describe('requests rejected by the router', () => {
    const securityHook = (_req: unknown, res: any) => {
      res.setHeader('x-security-hook', 'ran');
      return undefined;
    };

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it.each([
      ['a malformed percent-encoding', '/items/%', 400, 'FST_ERR_BAD_URL'],
      [
        'an over-long parameter',
        `/items/${'a'.repeat(101)}`,
        414,
        'FST_ERR_MAX_PARAM_LENGTH',
      ],
    ])(
      'should run the security hook for a request with %s',
      async (_name, url, statusCode, code) => {
        const handler = vi.fn(() => 'found');
        const hook = vi.fn(securityHook);
        fastifyAdapter.get('/items/:id', handler);
        fastifyAdapter.registerSecurityHook(hook);

        const res = await fastifyAdapter.inject({ method: 'GET', url });

        expect(res.statusCode).toBe(statusCode);
        expect(JSON.parse(res.body)).toMatchObject({ statusCode, code });
        expect(res.headers['x-security-hook']).toBe('ran');
        expect(hook).toHaveBeenCalledOnce();
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it("should send the router's error when the security hook throws", async () => {
      fastifyAdapter.registerSecurityHook((req, res) => {
        securityHook(req, res);
        throw new TypeError('the request has no params');
      });

      const res = await fastifyAdapter.inject({ method: 'POST', url: '/%' });

      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body)).toMatchObject({ code: 'FST_ERR_BAD_URL' });
      expect(res.headers['x-security-hook']).toBe('ran');
    });

    it('should keep a "frameworkErrors" option passed to the adapter', async () => {
      const frameworkErrors = vi.fn((_error, _req, reply: FastifyReply) =>
        reply.code(400).send('custom'),
      );
      fastifyAdapter = new FastifyAdapter({ frameworkErrors });
      fastifyAdapter.registerSecurityHook(securityHook);

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/%' });

      expect(res.body).toBe('custom');
      expect(frameworkErrors).toHaveBeenCalledOnce();
    });
  });

  describe('applyVersionFilter', () => {
    const registerVersionNeutralRoute = (
      type: VersioningType.MEDIA_TYPE | VersioningType.HEADER,
    ) => {
      fastifyAdapter.initHttpServer();
      const handler = (_req: FastifyRequest, reply: FastifyReply) =>
        fastifyAdapter.reply(reply, { ok: true }, 200);
      const versioningOptions: VersioningOptions =
        type === VersioningType.MEDIA_TYPE
          ? { type, key: 'v=' }
          : { type, header: 'X-API-Version' };
      const versionedHandler = fastifyAdapter.applyVersionFilter(
        handler,
        [VERSION_NEUTRAL, '2'],
        versioningOptions,
      );
      fastifyAdapter.get('/neutral', versionedHandler);
    };

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it('should serve a version-neutral route when the accept header carries no version (media type versioning)', async () => {
      registerVersionNeutralRoute(VersioningType.MEDIA_TYPE);
      await fastifyAdapter.getInstance().ready();

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: '/neutral',
        headers: { accept: 'application/json' },
      });
      expect(res.statusCode).toBe(200);
    });

    it('should serve a version-neutral route when the accept header is absent (media type versioning)', async () => {
      registerVersionNeutralRoute(VersioningType.MEDIA_TYPE);
      await fastifyAdapter.getInstance().ready();

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: '/neutral',
      });
      expect(res.statusCode).toBe(200);
    });

    it('should serve a version-neutral route when the version header is absent (header versioning)', async () => {
      registerVersionNeutralRoute(VersioningType.HEADER);
      await fastifyAdapter.getInstance().ready();

      const res = await fastifyAdapter.inject({
        method: 'GET',
        url: '/neutral',
      });
      expect(res.statusCode).toBe(200);
    });

    it.each([
      [
        'header',
        { type: VersioningType.HEADER, header: 'X-API-Version' },
        { 'x-api-version': '2' },
      ],
      [
        'media type',
        { type: VersioningType.MEDIA_TYPE, key: 'v=' },
        { accept: 'application/json;v=2' },
      ],
      [
        'custom',
        {
          type: VersioningType.CUSTOM,
          extractor: (request: any) => request.headers['x-api-version'],
        },
        { 'x-api-version': '2' },
      ],
    ] as const)(
      'should serve a versioned route on a Fastify instance passed to the adapter (%s versioning)',
      async (_type, versioningOptions, headers) => {
        const adapter = new FastifyAdapter(fastify());
        try {
          const handler = (_req: FastifyRequest, reply: FastifyReply) =>
            adapter.reply(reply, 'v2', 200);
          adapter.get(
            '/cats',
            adapter.applyVersionFilter(
              handler,
              '2',
              versioningOptions as VersioningOptions,
            ),
          );
          await adapter.getInstance().ready();

          const res = await adapter.inject({
            method: 'GET',
            url: '/cats',
            headers,
          });
          expect(res.statusCode).toBe(200);
          expect(res.payload).toBe('v2');
        } finally {
          await adapter.close();
        }
      },
    );

    describe('when the extractor of custom versioning throws', () => {
      const handler = vi.fn(() => 'found');
      const middleware = vi.fn((_req, _res, next: Function) => next());

      beforeEach(async () => {
        handler.mockClear();
        middleware.mockClear();
        fastifyAdapter.setErrorHandler((err: Error, _req, reply) =>
          reply.code(500).send(`error handler: ${err.message}`),
        );
        fastifyAdapter.setNotFoundHandler((_req, reply) =>
          reply.code(404).send('not found'),
        );
        const register = await fastifyAdapter.createMiddlewareFactory(
          RequestMethod.ALL,
        );
        register('/{*path}', middleware);
        const extractor = (req: { headers: Record<string, unknown> }) => {
          if (req.headers['x-throw']) {
            throw new Error('extractor failed');
          }
          return '1';
        };
        fastifyAdapter.get(
          '/versioned',
          fastifyAdapter.applyVersionFilter(handler, '1', {
            type: VersioningType.CUSTOM,
            extractor,
          }),
        );
        fastifyAdapter.get(
          '/neutral',
          fastifyAdapter.applyVersionFilter(handler, VERSION_NEUTRAL, {
            type: VersioningType.CUSTOM,
            extractor,
          }),
        );
      });

      it.each(['/versioned', '/neutral', '/unknown'])(
        'should pass the exception to the error handler for "%s"',
        async url => {
          const res = await fastifyAdapter.inject({
            method: 'GET',
            url,
            headers: { 'x-throw': '1' },
          });

          expect(res.statusCode).toBe(500);
          expect(res.body).toBe('error handler: extractor failed');
          expect(handler).not.toHaveBeenCalled();
          expect(middleware).not.toHaveBeenCalled();
        },
      );

      it('should route the next request', async () => {
        await fastifyAdapter.inject({
          method: 'GET',
          url: '/versioned',
          headers: { 'x-throw': '1' },
        });

        const res = await fastifyAdapter.inject({
          method: 'GET',
          url: '/versioned',
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toBe('found');
      });
    });
  });

  describe('all', () => {
    afterEach(async () => {
      await fastifyAdapter.close();
    });

    const registerVersion = (version: string) =>
      fastifyAdapter.all(
        '/all',
        fastifyAdapter.applyVersionFilter(() => `v${version}`, version, {
          type: VersioningType.HEADER,
          header: 'X-API-Version',
        }),
      );
    const send = (method: string, version?: string) =>
      fastifyAdapter.inject({
        method: method as 'GET',
        url: '/all',
        headers: version ? { 'x-api-version': version } : {},
        // Fastify requires a content type for QUERY requests
        ...(method === 'QUERY' && { payload: {} }),
      });

    it('should register the route for every supported method', () => {
      const methods: unknown[] = [];
      fastifyAdapter
        .getInstance()
        .addHook('onRoute', route => methods.push(route.method));

      fastifyAdapter.all('/all', () => 'all');

      expect(methods).toEqual([fastifyAdapter.getInstance().supportedMethods]);
    });

    it('should serve the methods Fastify does not support by default', async () => {
      fastifyAdapter.all('/all', () => 'all');

      for (const method of [
        'SEARCH',
        'PROPFIND',
        'PROPPATCH',
        'MKCOL',
        'COPY',
        'MOVE',
        'LOCK',
        'UNLOCK',
      ]) {
        expect((await send(method)).body).toBe('all');
      }
    });

    it('should serve a method whose first route is registered afterwards', async () => {
      fastifyAdapter.all('/all/*', () => 'all');
      fastifyAdapter.search('/*', () => 'search');

      const search = (url: string) =>
        fastifyAdapter.inject({ method: 'SEARCH' as 'GET', url });
      expect((await search('/all/1')).body).toBe('all');
      expect((await search('/other/1')).body).toBe('search');
    });

    // As when the SEARCH route comes first: an @All() route already serves
    // SEARCH on its path
    it.each([
      ['after', () => fastifyAdapter.all('/dup', () => 'all')],
      ['before', () => fastifyAdapter.search('/dup', () => 'search')],
    ])(
      'should reject a SEARCH route for the path of a route for every method registered %s it',
      (order, registerFirst) => {
        const registerSecond =
          order === 'after'
            ? () => fastifyAdapter.search('/dup', () => 'search')
            : () => fastifyAdapter.all('/dup', () => 'all');

        registerFirst();

        expect(registerSecond).toThrow(
          expect.objectContaining({ code: 'FST_ERR_DUPLICATED_ROUTE' }),
        );
      },
    );

    it('should only route requests for the version of the handler', async () => {
      registerVersion('1');

      for (const method of fastifyAdapter.getInstance().supportedMethods) {
        expect((await send(method, '1')).statusCode).toBe(200);
        expect((await send(method, '2')).statusCode).toBe(404);
        expect((await send(method)).statusCode).toBe(404);
      }
    });

    it('should route each version to its handler', async () => {
      registerVersion('1');
      registerVersion('2');

      expect((await send('POST', '1')).body).toBe('v1');
      expect((await send('POST', '2')).body).toBe('v2');
    });

    it('should apply the route config, constraints and schema', async () => {
      const handler = (req: FastifyRequest) =>
        String((req.routeOptions.config as { output?: string }).output);
      Reflect.defineMetadata(
        FASTIFY_ROUTE_CONFIG_METADATA,
        { output: 'config' },
        handler,
      );
      Reflect.defineMetadata(
        FASTIFY_ROUTE_CONSTRAINTS_METADATA,
        { host: 'allowed.example.com' },
        handler,
      );
      Reflect.defineMetadata(
        FASTIFY_ROUTE_SCHEMA_METADATA,
        {
          querystring: {
            type: 'object',
            properties: { id: { type: 'integer' } },
            required: ['id'],
          },
        },
        handler,
      );
      fastifyAdapter.all('/all', handler);

      const post = (url: string, host: string) =>
        fastifyAdapter.inject({ method: 'POST', url, headers: { host } });
      expect((await post('/all?id=1', 'allowed.example.com')).body).toBe(
        'config',
      );
      expect(
        (await post('/all?id=one', 'allowed.example.com')).statusCode,
      ).toBe(400);
      expect((await post('/all?id=1', 'other.example.com')).statusCode).toBe(
        404,
      );
    });

    it('should keep the route options passed by the caller', async () => {
      fastifyAdapter.all(
        '/options',
        { config: { output: 'config' } },
        (req: FastifyRequest) =>
          String((req.routeOptions.config as { output?: string }).output),
      );
      fastifyAdapter.all('/handler', {
        constraints: { host: 'allowed.example.com' },
        handler: () => 'all',
      });

      const post = (url: string, host = 'allowed.example.com') =>
        fastifyAdapter.inject({ method: 'POST', url, headers: { host } });
      expect((await post('/options')).body).toBe('config');
      expect((await post('/handler')).body).toBe('all');
      expect((await post('/handler', 'other.example.com')).statusCode).toBe(
        404,
      );
    });
  });

  describe('initHttpServer forceCloseConnections', () => {
    it('should close after inject() requests and run the onClose hooks', async () => {
      let onCloseCalled = false;
      fastifyAdapter.initHttpServer({ forceCloseConnections: true });
      fastifyAdapter.get('/', () => 'ok');
      fastifyAdapter.getInstance().addHook('onClose', async () => {
        onCloseCalled = true;
      });

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });
      expect(res.statusCode).toBe(200);

      await fastifyAdapter.close();
      expect(onCloseCalled).toBe(true);
    });
  });

  describe('initHttpServer return503OnClosing', () => {
    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it('should answer 503 with Connection: close once beforeClose() ran', async () => {
      fastifyAdapter.initHttpServer({ return503OnClosing: true });
      fastifyAdapter.get('/', () => 'ok');

      const before = await fastifyAdapter.inject({ method: 'GET', url: '/' });
      expect(before.statusCode).toBe(200);

      fastifyAdapter.beforeClose();

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });
      expect(res.statusCode).toBe(503);
      expect(res.headers.connection).toBe('close');
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      // The body Fastify itself sends once `close()` runs
      expect(res.body).toBe(
        '{"error":"Service Unavailable","message":"Service Unavailable","statusCode":503}',
      );
    });

    it('should answer 503 before Nest middleware runs', async () => {
      // `NestFactory.create()` calls `init()`, which registers middie,
      // before the application calls `initHttpServer()`
      await fastifyAdapter.init();
      fastifyAdapter.initHttpServer({ return503OnClosing: true });
      const middleware = vi.fn((_req, _res, next: () => void) => next());
      fastifyAdapter.use(middleware);
      fastifyAdapter.get('/', () => 'ok');

      fastifyAdapter.beforeClose();

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });
      expect(res.statusCode).toBe(503);
      expect(middleware).not.toHaveBeenCalled();
    });

    it('should keep serving requests after beforeClose() when return503OnClosing is not set', async () => {
      fastifyAdapter.initHttpServer({});
      fastifyAdapter.get('/', () => 'ok');

      fastifyAdapter.beforeClose();

      const res = await fastifyAdapter.inject({ method: 'GET', url: '/' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('ok');
    });
  });

  describe('kept-alive connections while shutting down', () => {
    afterEach(async () => {
      await fastifyAdapter.close();
    });

    const listen = async () => {
      await fastifyAdapter.getInstance().listen({ port: 0, host: '127.0.0.1' });
      return (fastifyAdapter.getHttpServer().address() as AddressInfo).port;
    };
    const request = (port: number, agent: http.Agent) =>
      new Promise<{ response: http.IncomingMessage; body: string }>(
        (resolve, reject) => {
          http
            .get({ host: '127.0.0.1', port, path: '/', agent }, response => {
              let body = '';
              response.setEncoding('utf8');
              response.on('data', chunk => (body += chunk));
              response.on('end', () => resolve({ response, body }));
            })
            .on('error', reject);
        },
      );

    it('should close the connection of a reply sent once shutting down', async () => {
      fastifyAdapter.initHttpServer({});
      fastifyAdapter.get('/', () => 'ok');
      const port = await listen();
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

      try {
        const before = await request(port, agent);
        fastifyAdapter.beforeClose();
        const during = await request(port, agent);

        expect(before.response.headers.connection).toBe('keep-alive');
        expect(during.response.statusCode).toBe(200);
        expect(during.body).toBe('ok');
        expect(during.response.headers.connection).toBe('close');
      } finally {
        agent.destroy();
      }
    });

    it('should close the connection of a raw response replied to once shutting down', async () => {
      fastifyAdapter.initHttpServer({});
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) => {
        // Nest middleware and the exception filters of its errors get the
        // raw response instead of the reply.
        fastifyAdapter.reply(reply.raw, 'ok');
      });
      const port = await listen();
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

      try {
        const before = await request(port, agent);
        fastifyAdapter.beforeClose();
        const during = await request(port, agent);

        expect(before.response.headers.connection).toBe('keep-alive');
        expect(during.response.statusCode).toBe(200);
        expect(during.body).toBe('ok');
        expect(during.response.headers.connection).toBe('close');
      } finally {
        agent.destroy();
      }
    });

    it('should close once the requests in flight are answered, without waiting for their connections to time out', async () => {
      fastifyAdapter.initHttpServer({});
      // In an object: a reply is a thenable that settles once its response
      // has finished
      let pending!: (handle: { reply: FastifyReply }) => void;
      const received = new Promise<{ reply: FastifyReply }>(
        resolve => (pending = resolve),
      );
      fastifyAdapter.get('/', (_req: FastifyRequest, reply: FastifyReply) =>
        pending({ reply }),
      );
      const port = await listen();
      // Far longer than the test may take
      fastifyAdapter.getHttpServer().keepAliveTimeout = 60_000;
      const agent = new http.Agent({ keepAlive: true });

      try {
        const response = request(port, agent);
        const { reply } = await received;
        const closing = fastifyAdapter.close();
        reply.send('done');

        expect((await response).response.headers.connection).toBe('close');
        await closing;
      } finally {
        agent.destroy();
      }
    });
  });

  describe('useBodyParser', () => {
    const registerEchoRoute = () =>
      fastifyAdapter.post(
        '/',
        (req: RawBodyRequest<FastifyRequest>, reply: FastifyReply) =>
          fastifyAdapter.reply(reply, {
            body: req.body,
            rawBody: req.rawBody?.toString(),
          }),
      );
    const post = (contentType: string, payload: string) =>
      fastifyAdapter.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': contentType },
        payload,
      });

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it('should keep the default parsers when another content type is registered', async () => {
      fastifyAdapter.useBodyParser('text/plain', true);
      fastifyAdapter.registerParserMiddleware(undefined, true);
      registerEchoRoute();

      const form = await post('application/x-www-form-urlencoded', 'msg=hello');
      expect(form.statusCode).toBe(200);
      expect(JSON.parse(form.body)).toEqual({
        body: { msg: 'hello' },
        rawBody: 'msg=hello',
      });

      const json = await post('application/json', '{"msg":"hello"}');
      expect(JSON.parse(json.body)).toEqual({
        body: { msg: 'hello' },
        rawBody: '{"msg":"hello"}',
      });
    });

    it.each([
      ['application/json', '{"msg":"hello"}'],
      ['application/x-www-form-urlencoded', 'msg=hello'],
      ['Application/JSON', '{"msg":"hello"}'],
    ])(
      'should parse %s with the default parser when no custom parser is given',
      async (contentType, payload) => {
        fastifyAdapter.useBodyParser(contentType, true, {
          bodyLimit: 10_485_760,
        });
        // Would throw FST_ERR_CTP_ALREADY_PRESENT if the defaults were registered again.
        fastifyAdapter.registerParserMiddleware(undefined, true);
        registerEchoRoute();

        const res = await post(contentType, payload);

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
          body: { msg: 'hello' },
          rawBody: payload,
        });
      },
    );

    it.each([
      ['a catch-all', '*'],
      ['a RegExp', /urlencoded/],
    ])(
      'should not replace %s custom parser with the default urlencoded one',
      async (_, type) => {
        fastifyAdapter.useBodyParser(type, true, {}, (_req, body, done) =>
          done(null, `custom:${body.toString()}`),
        );
        fastifyAdapter.registerParserMiddleware(undefined, true);
        registerEchoRoute();

        const res = await post(
          'application/x-www-form-urlencoded',
          'msg=hello',
        );

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
          body: 'custom:msg=hello',
          rawBody: 'msg=hello',
        });
      },
    );

    it.each([true, false])(
      'should parse text/plain to a string, as Fastify does, when no custom parser is given (rawBody: %s)',
      async rawBody => {
        fastifyAdapter.useBodyParser('text/plain', rawBody, {
          bodyLimit: 10_485_760,
        });
        fastifyAdapter.registerParserMiddleware(undefined, rawBody);
        registerEchoRoute();

        const res = await post('text/plain', 'hello');

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
          body: 'hello',
          ...(rawBody ? { rawBody: 'hello' } : {}),
        });
      },
    );

    it('should parse each content type of an array with its default parser', async () => {
      fastifyAdapter.useBodyParser(['application/json', 'text/plain'], true, {
        bodyLimit: 10_485_760,
      });
      fastifyAdapter.registerParserMiddleware(undefined, true);
      registerEchoRoute();

      const json = await post('application/json', '{"msg":"hello"}');
      expect(json.statusCode).toBe(200);
      expect(JSON.parse(json.body)).toEqual({
        body: { msg: 'hello' },
        rawBody: '{"msg":"hello"}',
      });

      const text = await post('text/plain', 'hello');
      expect(text.statusCode).toBe(200);
      expect(JSON.parse(text.body)).toEqual({
        body: 'hello',
        rawBody: 'hello',
      });
    });

    describe('with a "__proto__" key in a urlencoded body', () => {
      const form = 'application/x-www-form-urlencoded';
      const registerKeysRoute = () =>
        fastifyAdapter.post('/', (req: FastifyRequest, reply: FastifyReply) =>
          fastifyAdapter.reply(reply, {
            keys: Object.keys(req.body as object),
          }),
        );

      it.each([
        'msg=hello&__proto__=a',
        'msg=hello&__proto__=a&__proto__=b',
        'msg=hello&%5F_proto__=a',
      ])('should reject "%s" by default, as a JSON body', async payload => {
        fastifyAdapter.registerParserMiddleware();
        registerKeysRoute();

        const res = await post(form, payload);
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).message).toBe(
          'Object contains forbidden prototype property',
        );

        const json = await post(
          'application/json',
          '{"msg":"hello","__proto__":["a","b"]}',
        );
        expect(json.statusCode).toBe(400);
      });

      it('should accept a key that only contains "__proto__"', async () => {
        fastifyAdapter.registerParserMiddleware();
        registerKeysRoute();

        const res = await post(form, 'msg=hello&__proto__x=a&a__proto__=b');

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).keys).toEqual([
          'msg',
          '__proto__x',
          'a__proto__',
        ]);
      });

      it('should remove the key when "onProtoPoisoning" is "remove"', async () => {
        fastifyAdapter = new FastifyAdapter({ onProtoPoisoning: 'remove' });
        fastifyAdapter.registerParserMiddleware();
        registerKeysRoute();

        const res = await post(form, 'msg=hello&__proto__=a&__proto__=b');

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).keys).toEqual(['msg']);
      });

      it('should keep the key when "onProtoPoisoning" is "ignore"', async () => {
        fastifyAdapter = new FastifyAdapter({ onProtoPoisoning: 'ignore' });
        fastifyAdapter.registerParserMiddleware();
        registerKeysRoute();

        const res = await post(form, 'msg=hello&__proto__=a&__proto__=b');

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).keys).toEqual(['msg', '__proto__']);
      });

      it('should reject the key with the default parser registered through useBodyParser()', async () => {
        fastifyAdapter.useBodyParser(form, false, { bodyLimit: 10_485_760 });
        fastifyAdapter.registerParserMiddleware();
        registerKeysRoute();

        const res = await post(form, '__proto__=a&__proto__=b');

        expect(res.statusCode).toBe(400);
      });
    });

    describe('with a custom parser that returns a promise or throws', () => {
      type Done = (err: Error | null, body?: unknown) => void;
      const parse = (body: Buffer) => {
        if (body.toString() === 'malformed') {
          throw new Error('malformed body');
        }
        return `custom:${body.toString()}`;
      };
      const handler = vi.fn((req: FastifyRequest, reply: FastifyReply) =>
        fastifyAdapter.reply(reply, { body: req.body }),
      );

      beforeEach(() => {
        handler.mockClear();
        fastifyAdapter.setErrorHandler((err: Error, _req, reply) =>
          reply.code(500).send(`error handler: ${err.message}`),
        );
        fastifyAdapter.post('/', handler);
      });

      describe.each([
        [
          'an async parser that calls "done"',
          async (_req: unknown, body: Buffer, done: Done) => {
            await Promise.resolve();
            done(null, parse(body));
          },
        ],
        [
          'an async parser that calls "done" after it resolved',
          async (_req: unknown, body: Buffer, done: Done) => {
            const parsed = parse(await Promise.resolve(body));
            setImmediate(() => done(null, parsed));
          },
        ],
        [
          'a parser that resolves with the body',
          async (_req: unknown, body: Buffer) => {
            await Promise.resolve();
            return parse(body);
          },
        ],
        [
          'a synchronous parser that calls "done"',
          (_req: unknown, body: Buffer, done: Done) => {
            done(null, parse(body));
          },
        ],
      ])('%s', (_, parser) => {
        beforeEach(() => {
          fastifyAdapter.useBodyParser('text/custom', false, {}, parser as any);
        });

        it('should pass the parsed body to the handler once', async () => {
          const res = await post('text/custom', 'hello');
          await new Promise(resolve => setImmediate(resolve));

          expect(res.statusCode).toBe(200);
          expect(JSON.parse(res.body)).toEqual({ body: 'custom:hello' });
          expect(handler).toHaveBeenCalledOnce();
        });

        it('should pass what it throws or rejects with to the error handler', async () => {
          const res = await post('text/custom', 'malformed');

          expect(res.statusCode).toBe(500);
          expect(res.body).toBe('error handler: malformed body');
          expect(handler).not.toHaveBeenCalled();
        });
      });

      it('should log a rejection that follows a call to "done"', async () => {
        const error = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
        let rejection!: Promise<void>;
        fastifyAdapter.useBodyParser(
          'text/custom',
          false,
          {},
          (_req, body, done) => {
            done(null, parse(body));
            rejection = Promise.reject(new Error('parser failed'));
            return rejection;
          },
        );

        const res = await post('text/custom', 'hello');
        await rejection.catch(() => {});

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ body: 'custom:hello' });
        expect(handler).toHaveBeenCalledOnce();
        expect(error).toHaveBeenCalledOnce();
      });
    });
  });

  describe('use', () => {
    let adapter: FastifyAdapter;
    const handler = vi.fn(() => 'ok');

    beforeEach(() => {
      handler.mockClear();
      adapter = new FastifyAdapter();
      adapter.setErrorHandler((err: Error, _req, reply) =>
        reply.code(500).send(`error handler: ${err.message}`),
      );
    });

    afterEach(async () => {
      await adapter.close();
    });

    const rejecting = async () => {
      await Promise.resolve();
      throw new Error('rejected');
    };
    const get = (url = '/a') => adapter.inject({ method: 'GET', url });

    it('should pass the rejection of an async middleware to the error handler', async () => {
      await adapter.init();
      adapter.use(rejecting);
      adapter.get('/a', handler);

      const res = await get();

      expect(res.statusCode).toBe(500);
      expect(res.body).toBe('error handler: rejected');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should pass the rejection of a middleware queued before init to the error handler', async () => {
      adapter.use(rejecting);
      await adapter.init();
      adapter.get('/a', handler);

      const res = await get();

      expect(res.body).toBe('error handler: rejected');
    });

    it('should pass what a middleware throws after an earlier one called "next" asynchronously to the error handler', async () => {
      await adapter.init();
      adapter.use(async (_req: unknown, _res: unknown, next: () => void) => {
        await Promise.resolve();
        next();
      });
      adapter.use(() => {
        throw new Error('thrown');
      });
      adapter.get('/a', handler);

      const res = await get();

      expect(res.body).toBe('error handler: thrown');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should run the middleware of a path, and of a list, in the same way', async () => {
      await adapter.init();
      const calls: string[] = [];
      adapter.use('/a', (_req: unknown, _res: unknown, next: () => void) => {
        calls.push('path');
        next();
      });
      adapter.use([
        (_req: unknown, _res: unknown, next: () => void) => {
          calls.push('list');
          next();
        },
      ]);
      adapter.use('/b', [rejecting]);
      adapter.get('/a', handler);
      adapter.get('/b', handler);

      const a = await get('/a');
      const b = await get('/b');

      expect(a.body).toBe('ok');
      expect(b.body).toBe('error handler: rejected');
      expect(calls).toEqual(['path', 'list', 'list']);
    });

    it('should hand a function with more than three parameters to "use()" as it is', async () => {
      await adapter.close();
      adapter = new FastifyAdapter({ skipMiddie: true });
      await adapter.register(middie);
      const use = vi.spyOn(adapter.getInstance() as any, 'use');
      const errorHandler = (
        _err: unknown,
        _req: unknown,
        _res: unknown,
        next: () => void,
      ) => next();

      adapter.use(errorHandler);

      expect(use).toHaveBeenCalledWith(errorHandler);
    });
  });

  describe('listen', () => {
    const socketPath = '/run/app.sock';
    const namedPipe = String.raw`\\.\pipe\app`;

    const spyOnListen = () =>
      vi
        .spyOn(fastifyAdapter.getInstance(), 'listen')
        .mockResolvedValue('listening');

    it.each([70000, -1, 1.5, '70000', { port: 65536 }])(
      'should throw instead of listening on the invalid port %j',
      port => {
        const listen = spyOnListen();

        expect(() => fastifyAdapter.listen(port as any)).toThrow(
          expect.objectContaining({
            name: 'RangeError',
            code: 'ERR_SOCKET_BAD_PORT',
          }),
        );
        expect(listen).not.toHaveBeenCalled();
      },
    );

    it.each([0, 3000, '3000', { port: 65535 }, { host: 'localhost' }])(
      'should listen on the valid port %j',
      port => {
        const listen = spyOnListen();

        fastifyAdapter.listen(port as any);

        expect(listen).toHaveBeenCalledOnce();
      },
    );

    it('should listen on the default host for an empty host', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(3000, '');

      expect(listen).toHaveBeenCalledOnce();
      expect(listen.mock.calls[0][0]).toEqual({ port: 3000 });
      expect(listen.mock.calls[0][0]).not.toHaveProperty('host', '');
    });

    it('should listen on the default host for an empty host option', () => {
      const listen = spyOnListen();
      const callback = vi.fn();

      fastifyAdapter.listen({ port: 3000, host: '' }, callback);

      expect(listen).toHaveBeenCalledOnce();
      expect(listen.mock.calls[0][0]).not.toHaveProperty('host', '');
      expect(listen.mock.calls[0][1]).toBe(callback);
    });

    it('should listen on the host it is given', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(3000, '0.0.0.0');

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '0.0.0.0' },
        undefined,
      );
    });

    it('should listen on a string that is not a number as a path', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(socketPath);

      expect(listen).toHaveBeenCalledWith({ path: socketPath }, undefined);
    });

    it('should listen on a string that only starts with a number as a path', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen('3000abc');

      expect(listen).toHaveBeenCalledWith({ path: '3000abc' }, undefined);
    });

    it('should listen on a named pipe as a path', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(namedPipe);

      expect(listen).toHaveBeenCalledWith({ path: namedPipe }, undefined);
    });

    it('should not set the host when it listens on a path', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(socketPath, '127.0.0.1');

      expect(listen).toHaveBeenCalledWith({ path: socketPath }, undefined);
    });

    it('should pass the callback when it listens on a path', () => {
      const listen = spyOnListen();
      const callback = vi.fn();

      fastifyAdapter.listen(socketPath, callback);

      expect(listen).toHaveBeenCalledWith({ path: socketPath }, callback);
    });

    it('should keep a numeric string as a port', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen('3000', '127.0.0.1');

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '127.0.0.1' },
        undefined,
      );
    });

    it('should keep the options object as it is', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen({ port: 3000 });

      expect(listen).toHaveBeenCalledWith({ port: 3000 }, undefined);
    });

    it('should keep an options object with a file descriptor as it is', () => {
      const listen = spyOnListen();
      const callback = vi.fn();

      fastifyAdapter.listen({ fd: 3 }, callback);

      expect(listen).toHaveBeenCalledWith({ fd: 3 }, callback);
    });

    it('should keep a number as a port', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(3000, '127.0.0.1');

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '127.0.0.1' },
        undefined,
      );
    });

    it('should pass the callback that follows the host', () => {
      const listen = spyOnListen();
      const callback = vi.fn();

      fastifyAdapter.listen(3000, '127.0.0.1', callback);

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '127.0.0.1' },
        callback,
      );
    });

    it('should pass the backlog and the callback that follow the host', () => {
      const listen = spyOnListen();
      const callback = vi.fn();

      fastifyAdapter.listen(3000, '127.0.0.1', 511, callback);

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '127.0.0.1', backlog: 511 },
        callback,
      );
    });

    it('should not take the backlog for the callback', () => {
      const listen = spyOnListen();

      fastifyAdapter.listen(3000, '127.0.0.1', 511);

      expect(listen).toHaveBeenCalledWith(
        { port: 3000, host: '127.0.0.1', backlog: 511 },
        undefined,
      );
    });
  });

  describe('useStaticAssets / setViewEngine', () => {
    // `NestApplication` discards what these return, so the plugin has to reach
    // fastify before the caller's next statement — which in the documented
    // bootstrap is `listen()`.
    it('should register @fastify/static before returning', () => {
      const register = vi.spyOn(fastifyAdapter.getInstance(), 'register');

      fastifyAdapter.useStaticAssets({ root: import.meta.dirname });

      expect(register).toHaveBeenCalledOnce();
    });

    it('should register @fastify/view before returning', () => {
      const register = vi.spyOn(fastifyAdapter.getInstance(), 'register');

      fastifyAdapter.setViewEngine({ engine: { handlebars: {} } });

      expect(register).toHaveBeenCalledOnce();
    });

    describe('setHeaders', () => {
      let root: string;

      beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'nest-fastify-static-'));
        writeFileSync(join(root, 'report.txt'), 'report');
        fastifyAdapter = new FastifyAdapter();
      });

      afterEach(async () => {
        await fastifyAdapter.close();
        rmSync(root, { recursive: true, force: true });
      });

      const serve = async (options: Record<string, any>) => {
        fastifyAdapter.useStaticAssets({ root, ...options });
        const instance = fastifyAdapter.getInstance();
        await instance.ready();
        return instance;
      };

      it('should end only the response when setHeaders throws', async () => {
        const logError = vi
          .spyOn(fastifyAdapter['logger'], 'error')
          .mockImplementation(() => {});
        const headerError = new Error('Invalid character in header content');

        const instance = await serve({
          setHeaders: () => {
            throw headerError;
          },
        });

        await expect(
          instance.inject({ method: 'GET', url: '/report.txt' }),
        ).rejects.toThrow();
        expect(logError).toHaveBeenCalledWith(headerError);
      });

      it('should log a rejection of an async setHeaders', async () => {
        const logError = vi
          .spyOn(fastifyAdapter['logger'], 'error')
          .mockImplementation(() => {});
        const headerError = new Error('Lookup failed');

        const instance = await serve({
          setHeaders: async () => {
            throw headerError;
          },
        });

        const res = await instance.inject({
          method: 'GET',
          url: '/report.txt',
        });
        expect(res.statusCode).toBe(200);
        expect(res.payload).toBe('report');
        await vi.waitFor(() =>
          expect(logError).toHaveBeenCalledWith(headerError),
        );
      });

      it('should accept a setHeaders that returns the reply', async () => {
        let then: any;

        const instance = await serve({
          setHeaders: (reply: any) => {
            then = vi.spyOn(reply, 'then');
            return reply.header('X-Report', 'yes');
          },
        });

        const res = await instance.inject({
          method: 'GET',
          url: '/report.txt',
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['x-report']).toBe('yes');
        // `reply.then()` calls its first argument without checking it.
        expect(then).not.toHaveBeenCalledWith(undefined, expect.any(Function));
      });

      it('should call setHeaders with the arguments @fastify/static gives it', async () => {
        const setHeaders = vi.fn((reply: any) => {
          reply.header('X-Report', 'yes');
        });

        const instance = await serve({
          prefix: '/files',
          setHeaders,
        });

        const res = await instance.inject({
          method: 'GET',
          url: '/files/report.txt',
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['x-report']).toBe('yes');
        expect(setHeaders).toHaveBeenCalledWith(
          expect.anything(),
          join(root, 'report.txt'),
          expect.objectContaining({ size: 6 }),
        );
      });
    });
  });

  describe('enableCors', () => {
    const serve = async (options: any) => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.enableCors(options);
      fastifyAdapter.get('/', (_req, res) => {
        res.send({ ok: true });
      });
      const instance = fastifyAdapter.getInstance();
      await instance.ready();
      return instance.inject({
        method: 'GET',
        url: '/',
        headers: { origin: 'https://example.com' },
      });
    };

    afterEach(async () => {
      await fastifyAdapter.close();
    });

    it('should apply the options an async delegator calls back with', async () => {
      const response = await serve({
        delegator: async (_req: any, callback: any) => {
          callback(null, { origin: 'https://example.com' });
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(
        'https://example.com',
      );
    });

    it('should apply the options a callback delegator passed as options calls back with', async () => {
      fastifyAdapter.initHttpServer();
      fastifyAdapter.enableCors((req, callback) => {
        callback(null, {
          origin:
            req.headers.origin === 'https://allowed.example'
              ? 'https://allowed.example'
              : false,
        });
      });
      fastifyAdapter.get('/', (_req, res) => {
        res.send({ ok: true });
      });
      const instance = fastifyAdapter.getInstance();
      await instance.ready();
      const allowed = await instance.inject({
        method: 'GET',
        url: '/',
        headers: { origin: 'https://allowed.example' },
      });
      const disallowed = await instance.inject({
        method: 'GET',
        url: '/',
        headers: { origin: 'https://other.example' },
      });

      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'https://allowed.example',
      );
      expect(disallowed.statusCode).toBe(200);
      expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('should reject a top-level promise delegator instead of falling back to defaults', async () => {
      await expect(
        serve(async (_req: any) => ({ origin: 'https://shop.example' })),
      ).rejects.toThrow(TypeError);
    });

    it('should reject a rejecting top-level promise delegator without an unhandled rejection', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        await expect(
          serve(async () => {
            throw new Error('boom');
          }),
        ).rejects.toThrow(TypeError);
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('should apply the options a promise delegator resolves with', async () => {
      const res = await serve({
        delegator: async _req => ({ origin: 'https://shop.example' }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe(
        'https://shop.example',
      );
    });

    it('should fail the request when a promise delegator rejects', async () => {
      const res = await serve({
        delegator: async _req => {
          throw new Error('Tenant lookup failed');
        },
      });

      expect(res.statusCode).toBe(500);
      expect(res.body).toContain('Tenant lookup failed');
    });

    it('should fail the request when an async delegator rejects', async () => {
      const response = await serve({
        delegator: async (_req: any, _callback: any) => {
          throw new Error('Tenant lookup failed');
        },
      });

      expect(response.statusCode).toBe(500);
      expect(response.body).toContain('Tenant lookup failed');
    });

    it('should fail the request when an async delegator passed as options rejects', async () => {
      const response = await serve(async (_req: any, _callback: any) => {
        throw new Error('Tenant lookup failed');
      });

      expect(response.statusCode).toBe(500);
      expect(response.body).toContain('Tenant lookup failed');
    });

    it('should fail the request when an async delegator rejects on a later hook', async () => {
      const response = await serve({
        hook: 'preHandler',
        delegator: async (_req: any, _callback: any) => {
          throw new Error('Tenant lookup failed');
        },
      });

      expect(response.statusCode).toBe(500);
      expect(response.body).toContain('Tenant lookup failed');
    });

    it('should log a rejection after the delegator called back', async () => {
      const errorSpy = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const response = await serve({
        delegator: async (_req: any, callback: any) => {
          callback(null, { origin: 'https://example.com' });
          throw new Error('Tenant lookup failed');
        },
      });
      await new Promise(resolve => setImmediate(resolve));

      expect(response.statusCode).toBe(200);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Tenant lookup failed' }),
      );
    });
  });
});
