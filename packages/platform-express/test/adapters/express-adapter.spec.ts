import {
  RequestMethod,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { expect } from 'chai';
import { EventEmitter } from 'events';
import * as express from 'express';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import * as http from 'http';
import * as net from 'net';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import * as sinon from 'sinon';
import { PassThrough, Readable, Writable } from 'stream';
import * as request from 'supertest';

describe('ExpressAdapter', () => {
  afterEach(() => sinon.restore());

  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };

  describe('reply', () => {
    let expressAdapter: ExpressAdapter;

    const createResponse = () => ({
      status: sinon.stub(),
      send: sinon.stub(),
      json: sinon.stub(),
      getHeader: sinon.stub(),
      setHeader: sinon.stub(),
    });

    beforeEach(() => {
      expressAdapter = new ExpressAdapter(express());
    });

    // supertest would listen on every interface, where a request to
    // 127.0.0.1 may reach another process that has the same port there
    let servers: http.Server[] = [];
    const loopbackServer = () => {
      const server = http
        .createServer(expressAdapter.getInstance())
        .listen(0, '127.0.0.1');
      servers.push(server);
      return server;
    };
    afterEach(() => {
      servers.forEach(server => server.close());
      servers = [];
    });

    it('should force a JSON content type for error bodies sent with a non-JSON content type', () => {
      const response = createResponse();
      response.getHeader.returns('text/html');
      sinon.stub((expressAdapter as any).logger, 'warn');

      expressAdapter.reply(response, { statusCode: 400, message: 'Oops' }, 400);

      expect(response.setHeader.calledWith('Content-Type', 'application/json'))
        .to.be.true;
    });

    it('should force a JSON content type for error bodies without a "statusCode"', () => {
      const response = createResponse();
      response.getHeader.returns('text/html');
      const warnStub = sinon.stub((expressAdapter as any).logger, 'warn');
      // A custom HttpException body, e.g. new HttpException({ ... }, 404)
      const body = { status: 404, error: '<img src=x onerror=alert(1)>' };

      expressAdapter.reply(response, body, 404);

      expect(response.setHeader.calledWith('Content-Type', 'application/json'))
        .to.be.true;
      expect(warnStub.called).to.be.true;
      expect(response.json.calledWith(body)).to.be.true;
    });

    it('should send the standard body of the status for an Error body', () => {
      const response = Object.assign(createResponse(), { statusCode: 200 });
      response.status.callsFake(code => (response.statusCode = code));
      const error = Object.assign(new Error('invalid signature'), {
        config: { headers: { authorization: 'Bearer secret' } },
      });
      const exception = new UnauthorizedException(error);

      expressAdapter.reply(response, exception.getResponse(), 401);

      expect(response.json.calledOnce).to.be.true;
      expect(response.json.firstCall.args).to.deep.equal([
        {
          statusCode: 401,
          message: 'Unauthorized',
        },
      ]);
      expect(response.send.called).to.be.false;
    });

    it('should keep the content type of a text body sent with an error status', () => {
      const response = createResponse();
      response.getHeader.returns('text/html');

      expressAdapter.reply(response, '<h1>Not found</h1>', 404);

      expect(response.setHeader.called).to.be.false;
      expect(response.send.calledWith('<h1>Not found</h1>')).to.be.true;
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

        const { headers } = await request(loopbackServer())
          .get('/')
          .timeout(2000)
          .expect(400, { statusCode: 400, message: 'Bad' });
        expect(headers.trailer).to.be.undefined;
      });

      it('should send a file of known length without the header', async () => {
        serve(res =>
          expressAdapter.reply(res, new StreamableFile(Buffer.from('data'))),
        );

        const { headers } = await request(loopbackServer())
          .get('/')
          .timeout(2000)
          .expect(200);
        expect(headers.trailer).to.be.undefined;
        expect(headers['content-length']).to.equal('4');
      });

      it('should answer a file that failed before the reply', async () => {
        const source = new PassThrough();
        const file = new StreamableFile(source).setErrorLogger(() => {});
        source.destroy(new Error('ENOENT'));
        await new Promise(resolve => source.once('close', resolve));
        serve(res => expressAdapter.reply(res, file));

        await request(loopbackServer())
          .get('/')
          .timeout(2000)
          .expect(400, 'Bad Request');
      });

      it('should answer a file with a 204 without the header', async () => {
        serve(res =>
          expressAdapter.reply(res, new StreamableFile(Buffer.from('x')), 204),
        );

        const { headers } = await request(loopbackServer())
          .get('/')
          .timeout(2000)
          .expect(204);
        expect(headers.trailer).to.be.undefined;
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
        expect(response.headers.trailer).to.equal('Content-MD5');
        expect(response.trailers).to.deep.equal({ 'content-md5': 'abc' });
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
                .on('data', (chunk: string) => (data += chunk))
                .on('end', () => {
                  server.close();
                  resolve(data);
                })
                .on('error', reject);
            });
        });
        expect(raw).to.match(/^HTTP\/1\.1 200 OK\r\n/);
        expect(raw).to.not.match(/^Trailer:/im);
        expect(raw.endsWith('\r\n\r\ndata')).to.be.true;
      });
    });

    describe('when the body is a StreamableFile', () => {
      const createStreamResponse = () =>
        Object.assign(new PassThrough(), {
          getHeader: sinon.stub(),
          setHeader: sinon.stub(),
        });

      const waitFor = async (condition: () => boolean) => {
        for (let i = 0; i < 100 && !condition(); i++) {
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      };

      it('should destroy the source stream when the client disconnects', async () => {
        const source = new PassThrough();
        const errorHandler = sinon.stub();
        const errorLogger = sinon.stub();
        const file = new StreamableFile(source)
          .setErrorHandler(errorHandler)
          .setErrorLogger(errorLogger);
        const response = createStreamResponse();

        expressAdapter.reply(response, file);
        source.write('partial');
        response.destroy();

        await waitFor(() => source.destroyed);
        expect(source.destroyed).to.be.true;
        expect(errorHandler.called).to.be.false;
        expect(errorLogger.called).to.be.false;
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
        expect(connection.listenerCount('close')).to.equal(1);

        connection.emit('close');

        await waitFor(() => sources.every(source => source.destroyed));
        expect(sources.every(source => source.destroyed)).to.be.true;
      });

      it('should destroy the source stream when the client disconnected before the reply', async () => {
        const source = new PassThrough();
        const response = createStreamResponse();
        response.destroy();
        await new Promise(resolve => setImmediate(resolve));

        expressAdapter.reply(response, new StreamableFile(source));

        await waitFor(() => source.destroyed);
        expect(source.destroyed).to.be.true;
      });

      it('should not destroy a source that has ended', async () => {
        const source = new PassThrough({ autoDestroy: false });
        const response = createStreamResponse();
        response.resume();

        expressAdapter.reply(response, new StreamableFile(source));
        source.end('done');
        await new Promise(resolve => response.once('end', resolve));
        await new Promise(resolve => setImmediate(resolve));

        expect(source.readableEnded).to.be.true;
        expect(source.destroyed).to.be.false;
      });

      it('should keep the source open while the response is being written', async () => {
        const source = new PassThrough();
        const response = createStreamResponse();
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));

        expressAdapter.reply(response, new StreamableFile(source));
        source.write('first');
        await new Promise(resolve => setImmediate(resolve));

        expect(source.destroyed).to.be.false;
        source.end('second');
        await new Promise(resolve => response.once('end', resolve));
        expect(Buffer.concat(chunks).toString()).to.equal('firstsecond');
      });

      it('should report a source that failed before the reply to the error handler', async () => {
        // e.g. ENOENT from `fs.createReadStream()` while an interceptor awaits
        const source = new PassThrough();
        const errorHandler = sinon.stub();
        const file = new StreamableFile(source).setErrorHandler(errorHandler);
        const response = createStreamResponse();
        const error = new Error('ENOENT');
        source.destroy(error);
        await new Promise(resolve => setImmediate(resolve));

        expressAdapter.reply(response, file);

        expect(errorHandler.calledWith(error, response)).to.be.true;
        expect(response.setHeader.called).to.be.false;
      });

      ['image/', 'pdf', 'image/png'].forEach(type => {
        it(`should answer a source that fails with a plain-text 400 (type "${type}")`, async () => {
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
        });
      });

      it('should destroy the response when an async error handler rejects', async () => {
        const logError = sinon.stub((expressAdapter as any).logger, 'error');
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

        await waitFor(() => response.destroyed);
        expect(response.destroyed).to.be.true;
        expect(logError.calledWith(handlerError)).to.be.true;
      });

      it('should destroy the response when the error handler throws', async () => {
        const logger = sinon.stub((expressAdapter as any).logger, 'error');
        const source = new PassThrough();
        const handlerError = new TypeError('invalid media type');
        const file = new StreamableFile(source).setErrorHandler(() => {
          throw handlerError;
        });
        const response = createStreamResponse();

        expressAdapter.reply(response, file);
        source.destroy(new Error('ENOENT'));

        await waitFor(() => response.destroyed);
        expect(response.destroyed).to.be.true;
        expect(logger.calledWith(handlerError)).to.be.true;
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

          expect(Buffer.concat(chunks).toString()).to.equal(
            'first second third',
          );
        });

        it('should write an empty first chunk, which sends the headers early', async () => {
          const source = Readable.from(['', 'later']);
          const response = createStreamResponse();
          const write = sinon.spy(response, 'write');
          response.resume();

          expressAdapter.reply(response, new StreamableFile(source));
          await new Promise(resolve => response.once('end', resolve));

          expect(write.getCalls().map(call => call.args[0])).to.deep.equal([
            '',
            'later',
          ]);
        });

        (
          [
            ['an object', { id: 1 }],
            ['an array', ['a', 'b']],
            ['a number', 42],
          ] as const
        ).forEach(([name, chunk]) => {
          it(`should fail the stream on ${name} without writing it`, async () => {
            const errorHandler = sinon.spy();
            const response = createStreamResponse();
            const write = sinon.spy(response, 'write');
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

            await waitFor(() => errorHandler.callCount === sources.length);
            expect(errorHandler.callCount).to.equal(sources.length);
            const [error, target] = errorHandler.firstCall.args;
            expect(error).to.be.instanceOf(TypeError);
            expect(error.message).to.contain(
              'A StreamableFile can only send string and Uint8Array chunks',
            );
            expect(target).to.equal(response);
            expect(write.getCalls().some(call => call.args[0] === chunk)).to.be
              .false;
            for (const source of sources) {
              expect(source.destroyed).to.be.true;
              expect(source.readableEnded).to.be.false;
            }
          });
        });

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
          const end = sinon.spy(response, 'end');
          let headersSent = false;
          Object.defineProperty(response, 'headersSent', {
            get: () => headersSent,
          });
          response.on('data', () => (headersSent = true));
          const file = new StreamableFile(
            Readable.from(['first', ['a', 'b']]),
          ).setErrorLogger(() => {});

          expressAdapter.reply(response, file);

          await waitFor(() => response.destroyed);
          expect(response.destroyed).to.be.true;
          expect(headersSent).to.be.true;
          expect(end.called).to.be.false;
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
              getHeader: sinon.stub(),
              setHeader: sinon.stub(),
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
          await new Promise(resolve => setImmediate(resolve));

          expect(source.destroyed).to.be.true;
          expect(reads).to.be.lessThan(chunkCount);
        });

        it('should leave an error opening the source to the error handler', async () => {
          const errorHandler = sinon.stub();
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
          await new Promise(resolve => setImmediate(resolve));

          expect(errorHandler.calledOnce).to.be.true;
          expect(errorHandler.firstCall.args[0].message).to.equal('ENOENT');
          expect(errorHandler.firstCall.args[1]).to.equal(response);
          expect(response.writableEnded).to.be.false;
        });

        it('should answer a route that declares trailers', async () => {
          expressAdapter.getInstance().get('/', (_req, res) => {
            res.setHeader('Trailer', 'Content-MD5');
            expressAdapter.reply(res, new StreamableFile(Buffer.from('data')));
          });

          const { headers } = await request(loopbackServer())
            .head('/')
            .timeout(2000)
            .expect(200);
          expect(headers.trailer).to.be.undefined;
          expect(headers['content-length']).to.equal('4');
        });

        it('should pass an error ending the response to the error handler', async () => {
          const errorHandler = sinon.spy();
          const response = createHeadResponse();
          const endError = new Error('Invalid status message');
          const ended = new Promise<void>(resolve =>
            sinon.stub(response, 'end').callsFake(() => {
              setImmediate(resolve);
              throw endError;
            }),
          );

          expressAdapter.reply(
            response,
            new StreamableFile(Buffer.from('data')).setErrorHandler(
              errorHandler,
            ),
          );

          await ended;
          expect(errorHandler.calledWith(endError, response)).to.be.true;
        });
      });
    });
  });

  describe('enableCors', () => {
    let expressAdapter: ExpressAdapter;
    let server: http.Server;

    beforeEach(() => {
      expressAdapter = new ExpressAdapter(express());
      // supertest would listen on every interface, where a request to
      // 127.0.0.1 may reach another process that has the same port there
      server = http.createServer(expressAdapter.getInstance());
      return new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', () => resolve()),
      );
    });

    afterEach(() => server.close());

    const lookupError = new Error('Tenant lookup failed');
    const rejecting = async () => {
      throw lookupError;
    };
    // The route and an error handler, after the CORS middleware
    const get = () => {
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
      return request(server)
        .get('/')
        .set('Origin', 'https://shop.example')
        .timeout(2000);
    };

    it('should fail the request when an async origin function rejects', async () => {
      expressAdapter.enableCors({ origin: rejecting });
      await get().expect(500, 'Tenant lookup failed');
    });

    it('should fail the request when an async options delegate rejects', async () => {
      expressAdapter.enableCors(rejecting);
      await get().expect(500, 'Tenant lookup failed');
    });

    it('should fail the request when the origin function of delegated options rejects', async () => {
      expressAdapter.enableCors((_req: any, callback) =>
        callback(null as any, { origin: rejecting }),
      );
      await get().expect(500, 'Tenant lookup failed');
    });

    it('should apply the origin an async origin function passes on', async () => {
      expressAdapter.enableCors({
        origin: async (origin: any, callback: any) => {
          await Promise.resolve();
          callback(null, origin);
        },
      });
      await get()
        .expect('Access-Control-Allow-Origin', 'https://shop.example')
        .expect(200, 'ok');
    });

    it('should log a rejection after the origin was passed on', async () => {
      const logError = sinon.stub((expressAdapter as any).logger, 'error');
      expressAdapter.enableCors({
        origin: async (origin: any, callback: any) => {
          callback(null, origin);
          throw lookupError;
        },
      });
      await get().expect(200, 'ok');
      await waitFor(() => logError.called);
      expect(logError.calledWith(lookupError)).to.be.true;
    });
  });

  describe('useStaticAssets', () => {
    let expressAdapter: ExpressAdapter;
    let server: http.Server;
    let root: string;

    beforeEach(() => {
      expressAdapter = new ExpressAdapter(express());
      // supertest would listen on every interface, where a request to
      // 127.0.0.1 may reach another process that has the same port there
      server = http.createServer(expressAdapter.getInstance());
      return new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', () => resolve()),
      );
    });

    afterEach(() => server.close());

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'nest-static-'));
      await writeFile(join(root, 'report.txt'), 'report');
    });

    afterEach(() => rm(root, { recursive: true, force: true }));

    it('should end only the response when setHeaders throws', async () => {
      const logError = sinon.stub((expressAdapter as any).logger, 'error');
      const headerError = new Error('Invalid character in header content');
      expressAdapter.useStaticAssets(root, {
        setHeaders: () => {
          throw headerError;
        },
      });

      const failure = await request(server)
        .get('/report.txt')
        .timeout(2000)
        .then(
          () => undefined,
          (err: any) => err,
        );
      expect(failure?.code).to.equal('ECONNRESET');
      expect(logError.calledWith(headerError)).to.be.true;
    });

    it('should log a rejection of an async setHeaders', async () => {
      const logError = sinon.stub((expressAdapter as any).logger, 'error');
      const headerError = new Error('Lookup failed');
      expressAdapter.useStaticAssets(root, {
        setHeaders: async () => {
          throw headerError;
        },
      });

      await request(server).get('/report.txt').expect(200, 'report');
      await waitFor(() => logError.called);
      expect(logError.calledWith(headerError)).to.be.true;
    });

    it('should call setHeaders with the arguments and receiver send gives it', async () => {
      const setHeaders = sinon.spy((res: any) =>
        res.setHeader('X-Report', 'yes'),
      );
      expressAdapter.useStaticAssets(root, { prefix: '/files', setHeaders });

      await request(server)
        .get('/files/report.txt')
        .expect('X-Report', 'yes')
        .expect(200, 'report');
      const [, path, stat] = setHeaders.firstCall.args as any[];
      expect(path).to.equal(join(root, 'report.txt'));
      expect(stat.size).to.equal(6);
      // send's SendStream
      expect(setHeaders.firstCall.thisValue).to.be.instanceOf(EventEmitter);
    });
  });

  describe('render', () => {
    let expressAdapter: ExpressAdapter;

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
        callback(null, `${this.name}:${JSON.stringify({ name, user })}`);
      }
    }

    beforeEach(() => {
      expressAdapter = new ExpressAdapter(express());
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

      expect(viewModel).to.deep.equal({ name: 'Corner Shop' });
      expect(JSON.stringify(viewModel)).to.equal('{"name":"Corner Shop"}');
    });

    it('should pass on a value that is not an object as it is', () => {
      const response = { render: sinon.spy() };

      expressAdapter.render(response, 'index', undefined);

      expect(response.render.calledWith('index', undefined)).to.be.true;
    });
  });

  describe('registerParserMiddleware', () => {
    it('should register the express built-in parsers for json and urlencoded payloads', () => {
      const expressInstance = express();
      const jsonParserInstance = express.json();
      const urlencodedInstance = express.urlencoded();
      const jsonParserSpy = sinon
        .stub(express, 'json')
        .returns(jsonParserInstance);
      const urlencodedParserSpy = sinon
        .stub(express, 'urlencoded')
        .returns(urlencodedInstance);
      const useSpy = sinon.spy(expressInstance, 'use');
      const expressAdapter = new ExpressAdapter(expressInstance);
      useSpy.resetHistory();

      expressAdapter.registerParserMiddleware();

      expect(useSpy.calledTwice).to.be.true;
      expect(useSpy.calledWith(sinon.match.same(jsonParserInstance))).to.be
        .true;
      expect(useSpy.calledWith(sinon.match.same(urlencodedInstance))).to.be
        .true;
      expect(jsonParserSpy.calledOnceWith({})).to.be.true;
      expect(urlencodedParserSpy.calledOnceWith({ extended: true })).to.be.true;
    });

    it('should not register default parsers if custom parsers have already been registered', () => {
      const expressInstance = express();
      expressInstance.use(function jsonParser() {});
      expressInstance.use(function urlencodedParser() {});
      const useSpy = sinon.spy(expressInstance, 'use');
      const expressAdapter = new ExpressAdapter(expressInstance);
      useSpy.resetHistory();

      expressAdapter.registerParserMiddleware();

      expect(useSpy.called).to.be.false;
    });
  });

  describe('getRouteMatchingOptions', () => {
    it('should match paths case-insensitively and ignore a trailing slash by default', () => {
      expect(new ExpressAdapter().getRouteMatchingOptions()).to.deep.equal({
        caseSensitive: false,
        ignoreTrailingSlash: true,
      });
    });

    it('should follow the "case sensitive routing" and "strict routing" settings', () => {
      const app = express();
      app.set('case sensitive routing', true);
      app.set('strict routing', true);

      expect(new ExpressAdapter(app).getRouteMatchingOptions()).to.deep.equal({
        caseSensitive: true,
        ignoreTrailingSlash: false,
      });
    });

    it('should ignore settings changed after the router was created, as the router does', () => {
      const app = express();
      app.use((_req, _res, next) => next());
      app.set('case sensitive routing', true);
      app.set('strict routing', true);

      expect(new ExpressAdapter(app).getRouteMatchingOptions()).to.deep.equal({
        caseSensitive: false,
        ignoreTrailingSlash: true,
      });
    });
  });

  describe('createMiddlewareFactory', () => {
    // Plain-path routes such as forRoutes('*') carry no request method
    // (see RoutesMapper.getRouteInfoFromPath).
    const NO_REQUEST_METHOD = -1 as RequestMethod;
    let expressAdapter: ExpressAdapter;

    beforeEach(() => {
      expressAdapter = new ExpressAdapter();
    });

    for (const { method, path, expressMethod, registeredPath } of [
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
    ] as const) {
      it(`should register the exact-match path ${path} through "${expressMethod}" at ${registeredPath}`, () => {
        const expressInstance = expressAdapter.getInstance();
        const routeSpy = sinon.spy(expressInstance, expressMethod);
        const useSpy = sinon.spy(expressInstance, 'use');
        const handler = sinon.spy();

        expressAdapter.createMiddlewareFactory(method)(path, handler);

        expect(routeSpy.calledOnce).to.be.true;
        expect(routeSpy.firstCall.args[0]).to.equal(registeredPath);
        expect(routeSpy.firstCall.args[1]).to.be.a('function');
        expect(useSpy.called).to.be.false;
      });
    }

    it('should register the middleware itself on the exact-match path', () => {
      const allSpy = sinon.spy(expressAdapter.getInstance(), 'all');
      const middleware = sinon.spy();

      expressAdapter.createMiddlewareFactory(NO_REQUEST_METHOD)(
        '/api$',
        middleware,
      );

      // "/api" also matches "/api/", which "/api/*path" would not
      expect(allSpy.calledOnceWithExactly('/api', middleware)).to.be.true;
    });
  });
});
