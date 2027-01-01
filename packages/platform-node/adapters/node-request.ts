import { serialize as serializeCookie } from 'cookie';
import { sign as signCookie } from 'cookie-signature';
import encodeUrl from 'encodeurl';
import {
  IncomingMessage,
  type OutgoingHttpHeader,
  type OutgoingHttpHeaders,
  ServerResponse,
  STATUS_CODES,
  validateHeaderName,
  validateHeaderValue,
} from 'http';
import { parse as parseQueryString } from 'fast-querystring';
import { contentType as lookupContentType } from 'mime-types';
import onFinished from 'on-finished';
import { isAbsolute } from 'path';
import send from 'send';
import { Readable } from 'stream';
import typeIs from 'type-is';
import { types } from 'util';
import { getRoutingPath } from '../router/utils.js';
import { getHostname } from './utils/hostname.util.js';
import { onResponseClose } from './utils/on-response-close.util.js';
import { removeContentHeaders } from './utils/remove-content-headers.util.js';
import { setTextContentType } from './utils/set-text-content-type.util.js';
import { toWritableChunks } from './utils/to-writable-chunks.util.js';

const QUERY = Symbol('query');
const LOCALS = Symbol('locals');

/**
 * Set by the `NodeAdapter` on the HTTP server it creates: a function that
 * runs the error-handling middleware (and Nest's exception filters) for an
 * error raised after the route handler returned, such as by
 * `res.sendFile()`. Express reaches them through the `next()` it stores on
 * every request; the server is reachable from the request's socket, so this
 * costs nothing per request.
 *
 * @internal
 */
export const ROUTE_ERROR_HANDLER = Symbol('nestjs.node.routeErrorHandler');

/**
 * Set to `true` by the `NodeAdapter` on its HTTP server once the application
 * shuts down: from then on, responses close their connection (see
 * {@link NodeResponse.writeHead}).
 *
 * @internal
 */
export const SHUTTING_DOWN = Symbol('nestjs.node.shuttingDown');

/**
 * The headers, by lower-case name, the `NodeAdapter` handed to `writeHead()`.
 * Node does not keep them when no other header was set, so the response
 * remembers them for what reads its headers once it is sent (loggers, mostly).
 *
 * @internal
 */
export const REPLY_HEADERS = Symbol('nestjs.node.replyHeaders');

/**
 * What `req.app` returns: middleware written for Express reads settings from
 * it (`express-rate-limit` checks `req.app.get('trust proxy')`). There are no
 * Express settings here; `get()` reports the adapter's behavior.
 */
const NODE_APP = Object.freeze({
  /**
   * `'trust proxy'` is `false` (`req.ip` is the socket address) unless the
   * adapter's `trustProxy` option is set; every other setting is `undefined`.
   */
  get(setting: string): unknown {
    return setting === 'trust proxy' ? false : undefined;
  },
});

/**
 * Options of {@link NodeResponse.sendFile}, those of the `send` package, as
 * with Express' `res.sendFile()`.
 */
export interface NodeSendFileOptions {
  /** Directory a relative `path` is resolved against. */
  root?: string;
  /** `Cache-Control` max-age, in milliseconds or as a string ("1d"). */
  maxAge?: number | string;
  /** Extra headers, set once the file is known to exist. */
  headers?: Record<string, string | number | string[]>;
  /** How to treat dotfiles: `'ignore'` (404, the default), `'allow'` or `'deny'` (403). */
  dotfiles?: 'allow' | 'deny' | 'ignore';
  /** Whether to send an `ETag`. Defaults to `true`, as with Express. */
  etag?: boolean;
  lastModified?: boolean;
  cacheControl?: boolean;
  immutable?: boolean;
  acceptRanges?: boolean;
}

/**
 * Options of {@link NodeResponse.cookie}, as with Express' `res.cookie()`.
 */
export interface NodeCookieOptions {
  /** Lifetime in milliseconds (sent as `Expires` and `Max-Age`). */
  maxAge?: number;
  expires?: Date;
  /** Defaults to `/`. */
  path?: string;
  domain?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: boolean | 'lax' | 'strict' | 'none';
  priority?: 'low' | 'medium' | 'high';
  partitioned?: boolean;
  /** Signs the value with the secret `cookie-parser` sets on `req.secret`. */
  signed?: boolean;
  /** Encodes the value; `encodeURIComponent()` by default. */
  encode?: (value: string) => string;
}

/**
 * Request object handed to middleware and route handlers by the
 * `NodeAdapter`. It is a plain Node.js `IncomingMessage` (the HTTP server is
 * created with this class), extended with the handful of properties the Nest
 * core and common middleware read. Everything is defined on the prototype and
 * computed lazily, so a request that never reads `query` never parses the
 * query string.
 *
 * @publicApi
 */
export class NodeRequest extends IncomingMessage {
  /**
   * The request URL as received, before any mount point stripped a prefix
   * from `url`.
   */
  declare originalUrl: string;
  /**
   * Route parameters of the matched route (or middleware path).
   */
  declare params: Record<string, any>;
  /**
   * The route being run, as with Express' `req.route`: its path as
   * registered (`/users/:id`) and its methods (`{ get: true }`). Unset
   * before the request reaches a route.
   */
  declare route?: { path: string; methods: Record<string, boolean> };
  /**
   * Parsed request body, set by the body parsers.
   */
  declare body: any;
  /**
   * Unparsed request body, set by the body parsers when the `rawBody`
   * application option is enabled.
   */
  declare rawBody?: Buffer;
  /**
   * Path the current middleware is mounted on (see `use(path, handler)`).
   */
  declare baseUrl: string;
  /**
   * The response to this request, as with Express, for code that only holds
   * the request (a request-scoped provider, a GraphQL context).
   */
  declare res: NodeResponse;

  declare [QUERY]: Record<string, any> | undefined;

  /**
   * Query string parameters, parsed on first access.
   */
  get query(): Record<string, any> {
    let query = this[QUERY];
    if (query === undefined) {
      const url = this.url!;
      const index = url.indexOf('?');
      query = this[QUERY] =
        index === -1 ? {} : parseQueryString(url.slice(index + 1));
    }
    return query!;
  }

  set query(value: Record<string, any>) {
    this[QUERY] = value;
  }

  /**
   * Path of `url`, as the router matches it: the path of an absolute-form
   * target, percent-decoded except for reserved characters such as "%2F",
   * without the query string. Unlike Express' `req.path`, which keeps the
   * percent-encoding, a middleware checking it sees the path the routes see.
   */
  get path(): string {
    const url = this.url!;
    try {
      return getRoutingPath(url);
    } catch {
      // A malformed URL, which reaches no route (see NodeRouter)
      const index = url.indexOf('?');
      return index === -1 ? url : url.slice(0, index);
    }
  }

  /**
   * Host name from the `Host` header, without the port (from
   * `X-Forwarded-Host` for a trusted proxy, see the `trustProxy` option).
   */
  get hostname(): string | undefined {
    return getHostname(this.headers.host);
  }

  /**
   * Remote address of the underlying socket (the client's address from
   * `X-Forwarded-For` for a trusted proxy, see the `trustProxy` option).
   */
  get ip(): string | undefined {
    return this.socket?.remoteAddress;
  }

  /**
   * Addresses from `X-Forwarded-For`, from the client to the closest trusted
   * proxy, as Express lists them; empty unless the `trustProxy` option is set.
   */
  get ips(): string[] {
    return [];
  }

  /**
   * `'https'` over TLS, `'http'` otherwise (from `X-Forwarded-Proto` for a
   * trusted proxy, see the `trustProxy` option).
   */
  get protocol(): string {
    return (this.socket as { encrypted?: boolean })?.encrypted
      ? 'https'
      : 'http';
  }

  get secure(): boolean {
    return this.protocol === 'https';
  }

  /**
   * Returns a request header (case-insensitive), like Express' `req.get()`.
   */
  get(name: string): string | string[] | undefined {
    const lowerCaseName = name.toLowerCase();
    if (lowerCaseName === 'referer' || lowerCaseName === 'referrer') {
      return this.headers.referrer || this.headers.referer;
    }
    return this.headers[lowerCaseName];
  }

  /**
   * Alias of {@link NodeRequest.get}.
   */
  header(name: string): string | string[] | undefined {
    return this.get(name);
  }

  /**
   * Stand-in for the Express application, for middleware that reads its
   * settings: `req.app.get('trust proxy')` is `false` (or the `trustProxy`
   * option), every other setting `undefined`.
   */
  get app(): { get(setting: string): unknown } {
    return NODE_APP;
  }

  /**
   * Checks the request's `Content-Type` against `types`, like Express'
   * `req.is()`: returns the first matching type, `false` when none matches and
   * `null` when the request has no body. Types may be MIME types, wildcards
   * (`'text/*'`, `'+json'`) or extensions (`'json'`, `'html'`). Without
   * arguments, returns the request's media type.
   */
  is(...types: (string | string[])[]): string | false | null {
    return typeIs(this, types.flat());
  }
}

// Every request has a "body" (Express libraries check "'body' in req"), with
// no per-request property write until a parser sets one
Object.defineProperty(NodeRequest.prototype, 'body', {
  value: undefined,
  writable: true,
  configurable: true,
});

/**
 * Response object handed to middleware and route handlers by the
 * `NodeAdapter`: a plain Node.js `ServerResponse`, plus the small subset of
 * the Express response API that middleware and exception filters most often
 * rely on (`status()`, `send()`, `json()`, `set()`, `append()`, `cookie()`,
 * `redirect()`, `sendFile()`, `locals`...). These helpers live on
 * the prototype and add no per-request cost; unlike Express, `send()` does not
 * compute an `ETag`.
 *
 * @publicApi
 */
export class NodeResponse<
  Request extends IncomingMessage = NodeRequest,
> extends ServerResponse<Request> {
  declare [LOCALS]: Record<string, any> | undefined;
  declare [REPLY_HEADERS]: OutgoingHttpHeaders | undefined;

  getHeader(name: string) {
    return super.getHeader(name) ?? this[REPLY_HEADERS]?.[name.toLowerCase()];
  }

  getHeaders(): OutgoingHttpHeaders {
    return Object.assign(super.getHeaders(), this[REPLY_HEADERS]);
  }

  getHeaderNames(): string[] {
    return this[REPLY_HEADERS]
      ? Object.keys(this.getHeaders())
      : super.getHeaderNames();
  }

  hasHeader(name: string): boolean {
    return (
      super.hasHeader(name) ||
      this[REPLY_HEADERS]?.[name.toLowerCase()] !== undefined
    );
  }

  /**
   * Values scoped to this response, like Express' `res.locals`, for
   * middleware to pass data along. Created on first access.
   */
  get locals(): Record<string, any> {
    return (this[LOCALS] ??= Object.create(null));
  }

  set locals(value: Record<string, any>) {
    this[LOCALS] = value;
  }

  /**
   * Writes the status line and the headers, as `ServerResponse` does. Once
   * the application shuts down, with `Connection: close`: a kept-alive
   * connection would otherwise idle until `keepAliveTimeout`, which closing
   * the server waits for, and the client would reuse a connection about to
   * be closed.
   */
  writeHead(
    statusCode: number,
    reasonOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
    headers?: OutgoingHttpHeaders | OutgoingHttpHeader[],
  ): this {
    if ((this.socket as { server?: any } | null)?.server?.[SHUTTING_DOWN]) {
      this.shouldKeepAlive = false;
    }
    return omitInvalidTrailer(this, () =>
      super.writeHead(statusCode, reasonOrHeaders as string, headers),
    );
  }

  /**
   * Sets the status code. Chainable.
   */
  status(statusCode: number): this {
    this.statusCode = statusCode;
    return this;
  }

  /**
   * Sets a response header (or several, given an object). Chainable.
   */
  set(field: string | Record<string, any>, value?: any): this {
    if (typeof field === 'string') {
      let header = Array.isArray(value) ? value.map(String) : String(value);
      if (field.toLowerCase() === 'content-type') {
        if (Array.isArray(header)) {
          throw new TypeError('Content-Type cannot be set to an Array');
        }
        // Adds the charset, as Express does
        header = lookupContentType(header) || header;
      }
      this.setHeader(field, header);
    } else {
      for (const name of Object.keys(field)) {
        this.set(name, field[name]);
      }
    }
    return this;
  }

  /**
   * Alias of {@link NodeResponse.set}.
   */
  header(field: string | Record<string, any>, value?: any): this {
    return this.set(field, value);
  }

  /**
   * Appends a value to a response header, creating the header when missing,
   * like Express' `res.append()`. Chainable.
   */
  append(field: string, value: string | string[]): this {
    const previous = this.getHeader(field);
    let combined: unknown = value;
    if (previous) {
      combined = Array.isArray(previous)
        ? previous.concat(value)
        : Array.isArray(value)
          ? [previous, ...value]
          : [previous, value];
    }
    return this.set(field, combined);
  }

  /**
   * Sets a cookie, like Express' `res.cookie()`, for middleware written for
   * Express: objects are sent as `j:` + JSON, `maxAge` is in milliseconds and
   * `signed` uses the secret `cookie-parser` sets on `req.secret`. In your own
   * handlers, prefer Nest's adapter-agnostic cookies (`setCookie()`).
   * Chainable.
   */
  cookie(name: string, value: unknown, options?: NodeCookieOptions): this {
    const opts: Record<string, any> = { ...options };
    const secret = (this.req as { secret?: string }).secret;
    if (opts.signed && !secret) {
      throw new Error('cookieParser("secret") required for signed cookies');
    }
    let text =
      typeof value === 'object' ? 'j:' + JSON.stringify(value) : String(value);
    if (opts.signed) {
      text = 's:' + signCookie(text, secret!);
    }
    if (opts.maxAge != null) {
      const maxAge = opts.maxAge - 0;
      if (!Number.isNaN(maxAge)) {
        opts.expires = new Date(Date.now() + maxAge);
        opts.maxAge = Math.floor(maxAge / 1000);
      }
    }
    if (opts.path == null) {
      opts.path = '/';
    }
    return this.append('Set-Cookie', serializeCookie(name, String(text), opts));
  }

  /**
   * Expires a cookie, like Express' `res.clearCookie()`; `path` and `domain`
   * must match the ones the cookie was set with. Chainable.
   */
  clearCookie(name: string, options?: NodeCookieOptions): this {
    const opts: NodeCookieOptions = {
      path: '/',
      ...options,
      expires: new Date(1),
    };
    delete opts.maxAge;
    return this.cookie(name, '', opts);
  }

  /**
   * Returns a response header that was set earlier.
   */
  get(field: string) {
    return this.getHeader(field);
  }

  /**
   * Sets the `Content-Type` header, given a MIME type or, as with Express, a
   * file extension (`'json'`, `'.html'`, `'png'`). Chainable.
   */
  type(type: string): this {
    return this.set(
      'Content-Type',
      type.includes('/')
        ? type
        : lookupContentType(type) || 'application/octet-stream',
    );
  }

  /**
   * Sends a JSON response.
   */
  json(body: unknown): this {
    if (endWithoutBody(this)) {
      return this;
    }
    // Before any header, in case it throws (a BigInt, a circular reference)
    const text = JSON.stringify(body);
    setTextContentType(this, 'application/json; charset=utf-8');
    if (this.send !== NodeResponse.prototype.send) {
      // Through the res.send() a middleware wrapped, with the serialized body,
      // as Express' res.json() does
      this.send(text);
    } else if (text === undefined) {
      this.end();
    } else {
      endWithBody(this, text);
    }
    return this;
  }

  /**
   * Sends a response: objects, numbers and booleans as JSON, buffers, typed
   * arrays, `DataView`s and `ArrayBuffer`s as binary, a `Readable` stream
   * piped as binary, anything else as text. Unlike Express, strings default
   * to `text/plain` (as with the values route handlers return) and streams
   * are not sent as JSON;
   * set the `Content-Type` first to send HTML.
   */
  send(body?: unknown): this {
    if (body instanceof Readable) {
      // Before any way out below, whether it leaves the stream unread or
      // throws (the response was sent already)
      holdStream(this, body);
    }
    if (endWithoutBody(this)) {
      // Never read then, a stream would stay open
      if (body instanceof Readable) {
        body.destroy();
      }
      return this;
    }
    if (body === undefined || body === null) {
      this.end();
    } else if (typeof body === 'string') {
      setTextContentType(this, 'text/plain; charset=utf-8');
      endWithBody(this, body);
    } else if (isBinaryBody(body)) {
      if (!this.hasHeader('Content-Type')) {
        this.setHeader('Content-Type', 'application/octet-stream');
      }
      endWithBody(this, toBytes(body));
    } else if (body instanceof Readable) {
      sendStream(this, body);
    } else if (
      typeof body === 'object' ||
      typeof body === 'number' ||
      typeof body === 'boolean'
    ) {
      // As with Express 5
      return this.json(body);
    } else {
      return this.send(String(body));
    }
    return this;
  }

  /**
   * Sends the status code with its reason phrase as the body.
   */
  sendStatus(statusCode: number): this {
    this.statusCode = statusCode;
    this.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return this.send(STATUS_CODES[statusCode] ?? String(statusCode));
  }

  /**
   * Streams a file, like Express' `res.sendFile()` (both build on the `send`
   * package): `Content-Type` from the extension, `Content-Length`,
   * `Last-Modified`, `ETag`, ranges and conditional requests (304). `path` is
   * absolute, or relative to `options.root`. Throws when the path, or a header
   * of `options.headers`, is not valid.
   *
   * `callback(err)` is called once the transfer is done or failed (check
   * `res.headersSent` before responding). Without one, a failure goes to the
   * error-handling middleware and Nest's exception filters, as with Express:
   * a missing file is a 404, a directory answers like an unmatched route.
   * What the callback throws once `sendFile()` returned (or the promise it
   * returns rejects with) goes there as well, unlike with Express.
   */
  sendFile(
    path: string,
    options?: NodeSendFileOptions | ((err?: Error) => void) | null,
    callback?: (err?: Error) => void,
  ): void {
    if (!path) {
      throw new TypeError('path argument is required to res.sendFile');
    }
    if (typeof path !== 'string') {
      throw new TypeError('path must be a string to res.sendFile');
    }
    let done = callback;
    let opts: NodeSendFileOptions = {};
    if (typeof options === 'function') {
      done = options;
    } else if (options) {
      opts = { ...options };
    }
    if (!opts.root && !isAbsolute(path)) {
      throw new TypeError(
        'path must be absolute or specify root to res.sendFile',
      );
    }
    if (opts.headers) {
      // They are set once the file is found, after the route handler
      // returned, where nothing would catch what setHeader() throws for an
      // invalid one: they are checked here, and copied, so that what is set
      // is what was checked
      const headers = { ...opts.headers };
      for (const name of Object.keys(headers)) {
        validateHeaderName(name);
        validateHeaderValue(name, headers[name] as string);
      }
      opts.headers = headers;
    }
    opts.etag ??= true;
    const req = this.req;
    const file = send(req, encodeURI(path), opts as send.SendOptions);
    const report = (err: unknown) => {
      const handleError = (req.socket as any)?.server?.[ROUTE_ERROR_HANDLER];
      if (handleError) {
        handleError(err, req, this);
      } else {
        respondWithError(this, err);
      }
    };
    // Whatever the callback throws is an error: the router's next() takes a
    // falsy value and "route" for none, and "router" for leaving the router
    const reportThrown = (reason: unknown) =>
      report(
        !reason || reason === 'route' || reason === 'router'
          ? new Error(`res.sendFile() callback failed: ${String(reason)}`)
          : reason,
      );
    let returned = false;
    transferFile(this, file, opts, err => {
      if (done) {
        // The callback mostly runs from a listener of the send stream, once
        // the route handler returned, where nothing else would catch what it
        // throws (or the rejection of the promise it returns)
        try {
          const result: any = done(err);
          if (result !== undefined && typeof result?.then === 'function') {
            result.then(undefined, reportThrown);
          }
        } catch (error) {
          // send refuses some paths (a dotfile) at once: the caller of
          // sendFile() is still there to catch the error, as with Express
          if (!returned) {
            throw error;
          }
          reportThrown(error);
        }
        return;
      }
      // Client aborts and write errors are nothing to report, as with Express
      if (
        !err ||
        (err as any).code === 'ECONNABORTED' ||
        (err as any).syscall === 'write'
      ) {
        return;
      }
      report(err);
    });
    returned = true;
  }

  /**
   * Redirects to `url` (encoded into the `Location` header), with a 302 unless
   * a status code is given first, like Express' `res.redirect()`. The body is
   * a short note in plain text or HTML, whichever the client's `Accept`
   * header prefers, and empty when it accepts neither.
   */
  redirect(url: string): void;
  redirect(statusCode: number, url: string): void;
  redirect(statusCodeOrUrl: number | string, url?: string): void {
    // The overload is told by the number of arguments, as in Express: a
    // status code that is not a number (from a config value, for example)
    // must not be taken as the URL
    const hasStatusCode = url !== undefined;
    if (hasStatusCode && !Number.isInteger(statusCodeOrUrl)) {
      throw new TypeError(
        `Invalid status code: ${JSON.stringify(statusCodeOrUrl)}. Status code must be an integer.`,
      );
    }
    const statusCode = hasStatusCode ? (statusCodeOrUrl as number) : 302;
    const location = encodeUrl(
      hasStatusCode ? url : (statusCodeOrUrl as string),
    );
    const message = STATUS_CODES[statusCode] ?? String(statusCode);
    let body = '';
    switch (preferredRedirectType(this.req.headers.accept)) {
      case 'text':
        this.setHeader('Content-Type', 'text/plain; charset=utf-8');
        body = `${message}. Redirecting to ${location}`;
        break;
      case 'html':
        this.setHeader('Content-Type', 'text/html; charset=utf-8');
        // As Express 5.3 writes it
        body =
          `<!DOCTYPE html><head><title>${message}</title></head>` +
          `<body><p>${message}. Redirecting to ${escapeHtml(location)}</p></body>`;
        break;
    }
    this.statusCode = statusCode;
    this.setHeader('Location', location);
    appendVary(this, 'Accept');
    // A "Transfer-Encoding" forbids a "Content-Length" (RFC 9112)
    if (!this.hasHeader('Transfer-Encoding')) {
      this.setHeader('Content-Length', Buffer.byteLength(body));
    }
    this.end(this.req.method === 'HEAD' ? undefined : body);
  }
}

/**
 * Pipes a `send` stream into the response and calls `callback` once, when the
 * transfer ended, failed or was aborted: Express' `sendfile()`.
 */
function transferFile(
  res: ServerResponse,
  file: send.SendStream,
  options: NodeSendFileOptions,
  callback: (err?: Error) => void,
) {
  let done = false;
  let streaming: boolean | undefined;
  const finish = (err?: Error) => {
    if (!done) {
      done = true;
      callback(err);
    }
  };
  const onAborted = () =>
    finish(
      Object.assign(new Error('Request aborted'), { code: 'ECONNABORTED' }),
    );

  file.on('directory', () =>
    finish(Object.assign(new Error('EISDIR, read'), { code: 'EISDIR' })),
  );
  file.on('end', () => finish());
  file.on('error', (err: Error) => finish(err));
  file.on('file', () => {
    streaming = false;
  });
  file.on('stream', (stream: Readable) => {
    streaming = true;
    // send destroys the stream once the response is finished, which the
    // response of a pipelined request waiting behind others may never be
    onResponseClose(res, () => {
      if (!stream.readableEnded) {
        stream.destroy();
      }
    });
  });
  onFinished(res, (err: any) => {
    if (err && err.code === 'ECONNRESET') {
      return onAborted();
    }
    if (err) {
      return finish(err);
    }
    if (done) {
      return;
    }
    setImmediate(() => {
      if (streaming !== false && !done) {
        onAborted();
        return;
      }
      finish();
    });
  });
  if (options.headers) {
    const headers = options.headers;
    file.on('headers', (response: ServerResponse) => {
      for (const name of Object.keys(headers)) {
        response.setHeader(name, headers[name]);
      }
    });
  }
  file.pipe(res);
}

/**
 * Listens to a stream handed to `send()` and destroys it once the response is
 * over, whether it ends up piped or not. A stream left unread can still fail
 * (`fs.createReadStream()` reports a file it could not open even once
 * destroyed), and a stream that has just failed emits its 'error' on a later
 * tick.
 */
function holdStream(res: ServerResponse, stream: Readable) {
  stream.on('error', noop);
  // pipe() leaves the source open when the client disconnects early, or
  // while the response waits behind others pipelined on the connection
  onResponseClose(res, () => {
    if (!stream.readableEnded) {
      stream.destroy();
    }
  });
}

function noop() {}

/**
 * Pipes a stream into the response, as Fastify's `reply.send()` does. As JSON,
 * it would send the fields of the stream (e.g. the path of a file stream) and
 * leave the stream open.
 */
function sendStream(res: ServerResponse, stream: Readable) {
  // A stream that failed or was destroyed before (e.g. while an interceptor
  // awaited) emits nothing more, so piping it would never end the response
  if (stream.errored || (stream.destroyed && !stream.readableEnded)) {
    removeContentHeaders(res);
    respondWithError(res, stream.errored);
    return;
  }
  if (!res.hasHeader('Content-Type')) {
    res.setHeader('Content-Type', 'application/octet-stream');
  }
  const onError = (err?: Error) => {
    if (res.destroyed || res.writableEnded) {
      return;
    }
    if (!res.headersSent) {
      // The plain-text error cannot be decoded with the stream's encoding.
      removeContentHeaders(res);
    }
    respondWithError(res, err);
  };
  stream.on('error', onError);
  stream.once('close', () => {
    // destroy() without an error leaves pipe() waiting for an end event. Some
    // streams emit "close" themselves while their last data is yet to be read.
    if (stream.destroyed && !stream.readableEnded && !stream.errored) {
      onError();
    }
  });
  // Node discards the body of a HEAD response without applying backpressure,
  // so piping would read the whole source. The response ends once the source
  // is readable or has ended instead, which still leaves an error opening it
  // (e.g. a missing file) to the listener above.
  if (res.req?.method === 'HEAD') {
    const end = () => res.end();
    if (stream.readableEnded) {
      end();
    } else {
      stream.once('readable', end).once('end', end);
    }
    return;
  }
  toWritableChunks(stream, 'res.send()').pipe(res);
}

/**
 * Answers an error with its status and reason phrase, when there is no
 * adapter to hand it to (a `NodeRouter` mounted in another server, a stream
 * passed to `send()`).
 */
function respondWithError(res: ServerResponse, err: any) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // A directory answers like a missing file
  const status =
    err?.code === 'EISDIR' ? 404 : (err?.statusCode ?? err?.status);
  res.statusCode = status >= 400 && status < 600 ? status : 500;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(STATUS_CODES[res.statusCode]);
}

/**
 * Picks the redirect body Express would send for an `Accept` header: the
 * candidate with the highest quality, then the most specific matching range,
 * then the earlier range, then plain text over HTML (Express' order); `null`
 * when neither is acceptable.
 */
function preferredRedirectType(
  accept: string | undefined,
): 'text' | 'html' | null {
  if (!accept) {
    return 'text';
  }
  const ranges = accept.split(',').map((part, order) => {
    const [range, ...params] = part.trim().toLowerCase().split(';');
    const qParam = params.find(param => param.trim().startsWith('q='));
    const q = qParam ? Number(qParam.trim().slice(2)) : 1;
    const [type, subtype] = range.trim().split('/');
    return { type, subtype, q: Number.isNaN(q) ? 0 : q, order };
  });
  const rank = (subtype: 'plain' | 'html') => {
    let best: { q: number; specificity: number; order: number } | undefined;
    for (const range of ranges) {
      const specificity =
        range.type === 'text' && range.subtype === subtype
          ? 2
          : range.type === 'text' && range.subtype === '*'
            ? 1
            : range.type === '*' && range.subtype === '*'
              ? 0
              : -1;
      if (
        specificity >= 0 &&
        (specificity > (best?.specificity ?? -1) ||
          (specificity === best?.specificity &&
            range.q > (best?.q ?? -Infinity)))
      ) {
        best = { q: range.q, specificity, order: range.order };
      }
    }
    return best;
  };
  const text = rank('plain');
  const html = rank('html');
  const acceptable = [
    text && text.q > 0 ? { type: 'text' as const, ...text } : undefined,
    html && html.q > 0 ? { type: 'html' as const, ...html } : undefined,
  ].filter(candidate => candidate !== undefined);
  acceptable.sort(
    (a, b) => b.q - a.q || b.specificity - a.specificity || a.order - b.order,
  );
  return acceptable[0]?.type ?? null;
}

function appendVary(response: ServerResponse, field: string) {
  const vary = response.getHeader('Vary');
  if (vary === undefined) {
    response.setHeader('Vary', field);
    return;
  }
  const value = Array.isArray(vary) ? vary.join(', ') : String(vary);
  const fields = value.split(',').map(name => name.trim().toLowerCase());
  if (!fields.includes('*') && !fields.includes(field.toLowerCase())) {
    response.setHeader('Vary', value ? `${value}, ${field}` : field);
  }
}

function escapeHtml(text: string) {
  return text.replace(
    /[&<>"']/g,
    char =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ]!,
  );
}

/**
 * Commits the headers of a response with `writeHead`, without its "Trailer"
 * header when the body is not chunked (a HEAD response, or one of known
 * length): such a response has no trailers, and Node throws for the header.
 * A route that declares trailers sets it for its error replies as well.
 *
 * @internal
 */
export function omitInvalidTrailer<T>(
  response: ServerResponse,
  writeHead: () => T,
): T {
  try {
    return writeHead();
  } catch (err) {
    // Thrown before anything is written, so the headers can be committed again
    if (
      (err as NodeJS.ErrnoException | undefined)?.code !==
        'ERR_HTTP_TRAILER_INVALID' ||
      !response.hasHeader('Trailer')
    ) {
      throw err;
    }
    response.removeHeader('Trailer');
    return writeHead();
  }
}

/**
 * Whether a body is binary data: a `Buffer`, a typed array, a `DataView` or
 * a bare `ArrayBuffer`. The last is not a view, so it would otherwise be
 * serialized to JSON as `{}` and its bytes lost.
 */
export function isBinaryBody(
  body: unknown,
): body is ArrayBufferView | ArrayBufferLike {
  return ArrayBuffer.isView(body) || types.isAnyArrayBuffer(body);
}

/**
 * The bytes of a binary body (see {@link isBinaryBody}), which are sent as
 * they are (as Fastify does for views) rather than serialized to JSON.
 */
export function toBytes(body: ArrayBufferView | ArrayBufferLike): Uint8Array {
  return ArrayBuffer.isView(body)
    ? body instanceof Uint8Array
      ? body
      : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    : new Uint8Array(body);
}

// With an explicit "Content-Length", which Node.js leaves out in answer to
// HEAD requests otherwise, unless a "Transfer-Encoding" is set (as Express
// does), which forbids it
function endWithBody(response: ServerResponse, body: string | Uint8Array) {
  if (!response.hasHeader('Transfer-Encoding')) {
    response.setHeader(
      'Content-Length',
      typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
    );
  }
  response.end(body);
}

/**
 * Ends 204, 205 and 304 responses without a body or the headers describing
 * one, as Express does: RFC 9110 forbids a body for them, and a stray
 * "Content-Length" can desynchronize keep-alive connections. Returns whether
 * the response was ended.
 */
export function endWithoutBody(response: ServerResponse): boolean {
  const { statusCode } = response;
  if (statusCode !== 204 && statusCode !== 205 && statusCode !== 304) {
    return false;
  }
  response.removeHeader('Content-Type');
  response.removeHeader('Transfer-Encoding');
  if (statusCode === 205) {
    response.setHeader('Content-Length', '0');
  } else {
    response.removeHeader('Content-Length');
  }
  response.end();
  return true;
}
