import { EventSource } from 'eventsource';
import { createServer, IncomingMessage, OutgoingHttpHeaders } from 'http';
import { AddressInfo } from 'net';
import { Writable } from 'stream';
import { HeaderStream, SseStream } from '../../router/sse-stream.js';

const noop = () => {};

const written = (stream: Writable) =>
  new Promise((resolve, reject) =>
    stream.on('error', reject).on('finish', resolve),
  );

class Sink extends Writable implements HeaderStream {
  private readonly chunks: string[] = [];

  constructor(
    public readonly writeHead?: (
      statusCode: number,
      headers?: OutgoingHttpHeaders | string,
    ) => void,
  ) {
    super({ objectMode: true });
  }

  _write(
    chunk: any,
    encoding: string,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(chunk);
    callback();
  }

  get content() {
    return this.chunks.join('');
  }
}

describe('SseStream', () => {
  it('writes multiple multiline messages', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        data: 'hello\nworld',
      },
      noop,
    );
    sse.writeMessage(
      {
        data: 'bonjour\nmonde',
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: 1
data: hello
data: world

id: 2
data: bonjour
data: monde

`,
    );
  });

  it('writes object messages as JSON', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        data: { hello: 'world' },
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: 1
data: {"hello":"world"}

`,
    );
  });

  it('writes all message attributes', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        type: 'tea-time',
        id: 'the-id',
        retry: 222,
        data: 'hello',
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
event: tea-time
id: the-id
retry: 222
data: hello

`,
    );
  });

  it('writes retry even when the value is zero', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        id: 'the-id',
        retry: 0,
        data: 'hello',
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: the-id
retry: 0
data: hello

`,
    );
  });

  it('keeps the last explicit id across a retry-only message', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ id: '42', data: 'order' }, noop);
    sse.writeMessage({ retry: 1000 }, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe('\nid: 42\ndata: order\n\nretry: 1000\n\n');
  });

  it('keeps the incoming cursor until the next data event', async () => {
    const sse = new SseStream({
      headers: { 'last-event-id': '42' },
    } as IncomingMessage);
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ retry: 0, comment: 'backoff' }, noop);
    sse.writeMessage({ data: '' }, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe('\nretry: 0\n: backoff\n\nid: 1\ndata: \n\n');
  });

  it('only skips generated ids for comment-only messages without a cursor', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ comment: 'comment-only' }, noop);
    sse.writeMessage({ comment: 'with-type', type: 'notice' }, noop);
    sse.writeMessage({ comment: 'with-retry', retry: 1000 }, noop);
    sse.writeMessage({ comment: 'with-data', data: 'hello' }, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
: comment-only

event: notice
id: 1
: with-type

id: 2
retry: 1000
: with-retry

id: 3
: with-data
data: hello

`,
    );
  });

  it('writes empty and multiline comments', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ comment: '' }, noop);
    sse.writeMessage({ comment: 'first\r\nsecond\rthird\n\nfourth' }, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      [
        '',
        ': ',
        '',
        ': first',
        ': second',
        ': third',
        ': ',
        ': fourth',
        '',
        '',
      ].join('\n'),
    );
  });

  it('serializes empty data strings', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ data: '' }, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(['', 'id: 1', 'data: ', '', ''].join('\n'));
  });

  it('omits data when object toJSON() returns undefined', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    const error = await new Promise<Error | null | undefined>(resolve =>
      sse.writeMessage({ data: { toJSON: () => undefined } }, resolve),
    );
    sse.end();
    await written(sink);

    expect(error).toBeUndefined();
    expect(sink.content).toBe(['', 'id: 1', '', ''].join('\n'));
  });

  it('serializes primitive non-string data values', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage({ data: 0 } as any, noop);
    sse.writeMessage({ data: false } as any, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      ['', 'id: 1', 'data: 0', '', 'id: 2', 'data: false', '', ''].join('\n'),
    );
  });

  it('passes a message that cannot be formatted to the callback and keeps writing', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    const error = await new Promise<Error | null | undefined>(resolve =>
      sse.writeMessage({ comment: 5 } as any, resolve),
    );
    sse.writeMessage({ data: 'after' }, noop);
    sse.end();
    await written(sink);

    expect(error).toBeInstanceOf(TypeError);
    expect(sink.content).toBe(['', 'id: 1', 'data: after', '', ''].join('\n'));
  });

  it('does not write headers eagerly in pipe()', () => {
    const sse = new SseStream();
    let writeHeadCalled = false;
    const sink = new Sink(() => {
      writeHeadCalled = true;
    });
    sse.pipe(sink);
    expect(writeHeadCalled).toBe(false);
    expect(sse.headersCommitted).toBe(false);
  });

  it('sets headers on first message when destination looks like a HTTP Response', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(headers).toEqual({
            'Content-Type': 'text/event-stream',
            Connection: 'keep-alive',
            'Cache-Control':
              'private, no-cache, no-store, must-revalidate, max-age=0, no-transform',
            Pragma: 'no-cache',
            Expires: '0',
            'X-Accel-Buffering': 'no',
          });
          callback();
          return sink;
        },
      );
      sse.pipe(sink);
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('omits the Connection header when the request is served over HTTP/2', () =>
    new Promise<void>(callback => {
      const sse = new SseStream({
        httpVersionMajor: 2,
      } as unknown as IncomingMessage);
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(headers).toEqual({
            'Content-Type': 'text/event-stream',
            'Cache-Control':
              'private, no-cache, no-store, must-revalidate, max-age=0, no-transform',
            Pragma: 'no-cache',
            Expires: '0',
            'X-Accel-Buffering': 'no',
          });
          callback();
          return sink;
        },
      );
      sse.pipe(sink);
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('sets additional headers when provided', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(headers).toHaveProperty('access-control-headers');
          expect(headers['access-control-headers']).toBe('some-cors-value');
          callback();
          return sink;
        },
      );

      sse.pipe(sink, {
        additionalHeaders: { 'access-control-headers': 'some-cors-value' },
      });
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('keeps the event stream content type over an additional one', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(headers['Content-Type']).toBe('text/event-stream');
          callback();
          return sink;
        },
      );

      sse.pipe(sink, {
        additionalHeaders: { 'Content-Type': 'application/json' },
      });
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('drops an additional header that differs from an event stream header only in case', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          const names = Object.keys(headers).map(name => name.toLowerCase());
          expect(new Set(names).size).toBe(names.length);
          callback();
          return sink;
        },
      );

      sse.pipe(sink, {
        additionalHeaders: {
          'content-type': 'application/json',
          'CACHE-CONTROL': 'public',
        },
      });
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('reads additional headers when the headers are committed', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(headers['x-late']).toBe('set');
          callback();
          return sink;
        },
      );
      const replyHeaders: Record<string, string> = {};

      sse.pipe(sink, { additionalHeaders: () => replyHeaders });
      replyHeaders['x-late'] = 'set';
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('reads the status code when the headers are committed', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(status).toBe(202);
          callback();
          return sink;
        },
      );
      let replyStatus = 200;

      sse.pipe(sink, { statusCode: () => replyStatus });
      replyStatus = 202;
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('defaults to 200 when the status code function returns nothing', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(status).toBe(200);
          callback();
          return sink;
        },
      );

      sse.pipe(sink, { statusCode: () => undefined });
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('does not throw when committing before it is piped', () => {
    const sse = new SseStream();

    expect(() => sse.commitHeaders()).not.toThrow();
    expect(sse.headersCommitted).toBe(false);
  });

  it('sets custom status code when provided', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(status).toBe(404);
          callback();
          return sink;
        },
      );

      sse.pipe(sink, {
        statusCode: 404,
      });
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('defaults to 200 status code when not provided', () =>
    new Promise<void>(callback => {
      const sse = new SseStream();
      const sink = new Sink(
        (status: number, headers: string | OutgoingHttpHeaders) => {
          expect(status).toBe(200);
          callback();
          return sink;
        },
      );

      sse.pipe(sink);
      sse.writeMessage({ data: 'trigger' }, noop);
    }));

  it('does not throw when destination is ended before first message', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);
    sink.end();
    await written(sink);

    sse.writeMessage({ data: 'ignored' }, noop);
    expect(sse.headersCommitted).toBe(false);
  });

  it('preserves explicit id of 0 in writeMessage', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        id: '0',
        data: 'first',
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: 0
data: first

`,
    );
  });

  it('generates an id for each write without modifying a reused message', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);
    const ping = { data: 'ping' };

    sse.writeMessage(ping, noop);
    sse.writeMessage(ping, noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: 1
data: ping

id: 2
data: ping

`,
    );
    expect(ping).toEqual({ data: 'ping' });
  });

  it('writes a frozen message with a generated id', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(Object.freeze({ data: 'ping' }), noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
id: 1
data: ping

`,
    );
  });

  it('reads the getters of a message class when generating an id', async () => {
    class Ping {
      get type() {
        return 'ping';
      }
      get data() {
        return 'pong';
      }
    }
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(new Ping(), noop);
    sse.end();
    await written(sink);

    expect(sink.content).toBe(
      `
event: ping
id: 1
data: pong

`,
    );
  });

  it('serializes id of 0 in _transform', async () => {
    const sse = new SseStream();
    const sink = new Sink();
    sse.pipe(sink);

    sse.writeMessage(
      {
        id: '0',
        type: 'ping',
        data: 'hello',
      },
      noop,
    );
    sse.end();
    await written(sink);

    expect(sink.content).toContain('id: 0\n');
  });

  it('optimises the socket for streaming over HTTP/1.1', () => {
    const calls: string[] = [];
    const socket = {
      setKeepAlive: () => calls.push('setKeepAlive'),
      setNoDelay: () => calls.push('setNoDelay'),
      setTimeout: () => calls.push('setTimeout'),
    };

    new SseStream({
      httpVersionMajor: 1,
      socket,
    } as unknown as IncomingMessage);

    expect(calls).toEqual(['setKeepAlive', 'setNoDelay', 'setTimeout']);
  });

  it('leaves the socket untouched when the request is served over HTTP/2', () => {
    const calls: string[] = [];
    const socket = {
      setKeepAlive: () => calls.push('setKeepAlive'),
      setNoDelay: () => calls.push('setNoDelay'),
      setTimeout: () => calls.push('setTimeout'),
    };

    new SseStream({
      httpVersionMajor: 2,
      socket,
    } as unknown as IncomingMessage);

    expect(calls).toEqual([]);
  });

  it('tolerates a socket without the tuning methods', () => {
    // Runtimes that emulate "node:http" (e.g. Cloudflare Workers) expose a
    // socket-like object that only carries address information
    const socket = { remoteAddress: '127.0.0.1', destroy: () => {} };

    expect(
      () =>
        new SseStream({
          httpVersionMajor: 1,
          socket,
        } as unknown as IncomingMessage),
    ).not.toThrow();
  });

  it('allows an eventsource to connect', () =>
    new Promise<void>(callback => {
      let sse: SseStream;
      const server = createServer((req, res) => {
        sse = new SseStream(req);
        sse.pipe(res);
        sse.writeMessage({ data: 'hello' }, noop);
      });

      server.listen(0, '127.0.0.1', () => {
        const es = new EventSource(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        );
        es.onmessage = e => {
          expect(e.data).toBe('hello');
          es.close();
          server.close(callback);
        };
        es.onerror = e =>
          callback(new Error(`Error from EventSource: ${JSON.stringify(e)}`));
      });
    }));
});
