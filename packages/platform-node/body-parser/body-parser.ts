import { AsyncResource } from 'async_hooks';
import type { IncomingMessage, ServerResponse } from 'http';
import contentType from 'content-type';
import qs from 'qs';
import secureJson from 'secure-json-parse';
import type { Transform } from 'stream';
import typeIs from 'type-is';
import { createBrotliDecompress, createGunzip, createInflate } from 'zlib';

/**
 * Options shared by every body parser. They mirror the ones of the
 * `body-parser` package, so that applications moving from the
 * `ExpressAdapter` keep their configuration.
 *
 * @publicApi
 */
export interface NodeBodyParserOptions {
  /**
   * Maximum body size, in bytes or as a string such as `'100kb'`.
   * Defaults to `'100kb'`. It applies to the body after decompression; on the
   * wire, a compressed body may be up to an eighth plus 64 KiB larger.
   */
  limit?: number | string;
  /**
   * Whether to decompress `gzip`, `deflate` and `br` bodies. Defaults to
   * `true`; when `false`, compressed bodies are rejected with a 415.
   */
  inflate?: boolean;
  /**
   * Media type(s) the parser handles, or a function deciding it.
   */
  type?: string | string[] | ((req: IncomingMessage) => boolean);
  /**
   * Called with the raw body before parsing; throw to reject the request
   * with a 403.
   */
  verify?: (
    req: IncomingMessage,
    res: ServerResponse,
    buffer: Buffer,
    encoding: string,
  ) => void;
}

/**
 * What to do with a body that tries to inject prototype properties, as with
 * Fastify: reject it with a 400 (`'error'`, the default), drop the offending
 * keys (`'remove'`), or keep them (`'ignore'`, the `body-parser` behavior).
 *
 * @publicApi
 */
export type NodePoisoningAction = 'error' | 'remove' | 'ignore';

/**
 * @publicApi
 */
export interface NodePrototypePoisoningOptions {
  /**
   * Action for `"__proto__"` keys. Defaults to `'error'`. In urlencoded
   * bodies, `qs` drops these keys itself, so `'remove'` and `'ignore'` both
   * leave them out there.
   */
  onProtoPoisoning?: NodePoisoningAction;
  /**
   * Action for `constructor.prototype` keys. Defaults to `'error'`.
   */
  onConstructorPoisoning?: NodePoisoningAction;
}

/**
 * @publicApi
 */
export interface NodeJsonParserOptions
  extends NodeBodyParserOptions, NodePrototypePoisoningOptions {
  /**
   * Only accept arrays and objects. Defaults to `true`.
   */
  strict?: boolean;
  reviver?: (key: string, value: any) => any;
}

/**
 * @publicApi
 */
export interface NodeUrlencodedParserOptions
  extends NodeBodyParserOptions, NodePrototypePoisoningOptions {
  /**
   * Parse nested objects and arrays (`a[b]=c`) with `qs`. Defaults to
   * `false`.
   */
  extended?: boolean;
  /**
   * Maximum number of parameters. Defaults to `1000`.
   */
  parameterLimit?: number;
  /**
   * Maximum nesting depth with `extended`. Defaults to `32`.
   */
  depth?: number;
  /**
   * Charset used when the request does not specify one: `'utf-8'` (the
   * default) or `'iso-8859-1'`.
   */
  defaultCharset?: 'utf-8' | 'iso-8859-1';
  /**
   * Picks the charset from a `utf8=✓` parameter (which is dropped), as
   * Rails and some HTML forms send. Defaults to `false`.
   */
  charsetSentinel?: boolean;
  /**
   * Decodes HTML numeric entities (`&#9786;`), which browsers send for
   * characters an `iso-8859-1` form cannot encode. Defaults to `false`.
   */
  interpretNumericEntities?: boolean;
}

/**
 * @publicApi
 */
export interface NodeTextParserOptions extends NodeBodyParserOptions {
  /**
   * Charset used when the request does not specify one. Defaults to
   * `'utf-8'`.
   */
  defaultCharset?: string;
}

type Middleware = (req: any, res: any, next: (err?: any) => void) => void;

interface ReaderOptions {
  limit: number;
  inflate: boolean;
  matchesType: (req: IncomingMessage) => boolean;
  verify: NodeBodyParserOptions['verify'];
  /** Charsets the parser accepts, `undefined` for any. */
  isValidCharset?: (charset: string) => boolean;
  defaultCharset: string;
}

const UNITS: Record<string, number> = {
  b: 1,
  kb: 2 ** 10,
  mb: 2 ** 20,
  gb: 2 ** 30,
  tb: 2 ** 40,
  pb: 2 ** 50,
};

function parseLimit(limit: number | string | null | undefined): number {
  if (limit === undefined || limit === null) {
    return 100 * 1024;
  }
  if (typeof limit === 'number') {
    // An invalid limit must not silently disable the size check
    // (body-parser CVE-2026-12590); `Infinity` disables it on purpose
    if (Number.isNaN(limit) || limit < 0) {
      throw new TypeError(`Invalid body size limit: ${limit}`);
    }
    return limit;
  }
  const match =
    typeof limit === 'string'
      ? /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb|pb)?\s*$/i.exec(limit)
      : null;
  if (!match) {
    throw new TypeError(`Invalid body size limit: "${limit}"`);
  }
  return Math.floor(
    parseFloat(match[1]) * UNITS[(match[2] ?? 'b').toLowerCase()],
  );
}

function createHttpError(
  statusCode: number,
  message: string,
  type: string,
  properties: object = {},
  ErrorClass: typeof Error = Error,
) {
  const error = new ErrorClass(message);
  return Object.assign(error, {
    status: statusCode,
    statusCode,
    expose: statusCode < 500,
    type,
    ...properties,
  });
}

/**
 * Media type of the request (`content-type` without its parameters), lower
 * case.
 */
function getMediaType(req: IncomingMessage): string {
  const contentType = req.headers['content-type'];
  if (!contentType) {
    return '';
  }
  const index = contentType.indexOf(';');
  return (index === -1 ? contentType : contentType.slice(0, index))
    .trim()
    .toLowerCase();
}

// A client sends the same header with every request, so it is parsed once
let cachedHeader = '';
let cachedCharset: string | undefined;

function getCharset(req: IncomingMessage): string | undefined {
  const header = req.headers['content-type'];
  if (!header || header.indexOf(';') === -1) {
    return undefined;
  }
  if (header !== cachedHeader) {
    cachedHeader = header;
    try {
      // RFC 9110 parameter parsing (quoted strings included), as body-parser
      // does, so that a "charset=" inside another parameter's quoted value is
      // not mistaken for the charset
      cachedCharset = contentType
        .parse(header)
        .parameters.charset?.toLowerCase();
    } catch {
      cachedCharset = undefined;
    }
  }
  return cachedCharset;
}

function createTypeMatcher(
  type: NodeBodyParserOptions['type'],
  defaultType: string,
): (req: IncomingMessage) => boolean {
  if (typeof type === 'function') {
    return type;
  }
  const types =
    type === undefined ? [defaultType] : ([] as string[]).concat(type);
  // Plain media types (the defaults) are compared directly, anything else
  // ("json", "application/*", "*/*+json"...) goes through "type-is"
  if (types.every(t => t.includes('/') && !/[*+]/.test(t))) {
    const mediaTypes = new Set(types.map(t => t.toLowerCase()));
    return req => mediaTypes.has(getMediaType(req));
  }
  return req => typeIs(req, types) !== false;
}

function hasBody(req: IncomingMessage) {
  return (
    req.headers['transfer-encoding'] !== undefined ||
    req.headers['content-length'] !== undefined
  );
}

/**
 * Picks the function that creates the decoder of the body, `undefined` when
 * the body is not compressed.
 */
function getDecoderFactory(
  req: IncomingMessage,
  inflate: boolean,
): (() => Transform) | undefined {
  // An empty header is an empty list of codings, as body-parser reads it
  const encoding = (
    req.headers['content-encoding'] || 'identity'
  ).toLowerCase();
  if (encoding === 'identity') {
    return undefined;
  }
  if (!inflate) {
    throw createHttpError(
      415,
      'content encoding unsupported',
      'encoding.unsupported',
      { encoding },
    );
  }
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return createGunzip;
    case 'deflate':
      return createInflate;
    case 'br':
      return createBrotliDecompress;
    default:
      throw createHttpError(
        415,
        `unsupported content encoding "${encoding}"`,
        'encoding.unsupported',
        { encoding },
      );
  }
}

/**
 * How many bytes of a compressed body are read off the request. The limit of
 * the parser applies to the decompressed body, and a body within it can be
 * larger once compressed: by one eighth at most (the fixed codes of DEFLATE
 * spend up to 9 bits on a byte), plus the framing of the format, for which
 * 64 KiB leave ample room.
 */
function getCompressedLimit(limit: number) {
  return limit + limit / 8 + 64 * 1024;
}

/**
 * How many bodies are decompressed at once, process-wide; the others wait
 * for their turn. A decoder holds its state (up to 16 MiB of window for
 * Brotli, as the stream declares) from its first byte to its last, and zlib
 * works through all decoders a few output chunks at a time, on a thread pool
 * of 4 by default, so without a bound every body in flight would hold one.
 */
const MAX_ACTIVE_DECODERS = 4;

/**
 * Runs the decoding of one body at a time per slot, in arrival order.
 *
 * @internal
 */
export class DecoderSlots {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly size: number) {}

  /** The number of decodings that wait for a slot. */
  public get pending() {
    return this.waiting.length;
  }

  /**
   * Calls `start` once a slot is free, which then has to be given back with
   * `release()`. A start that waited runs in the async context of this call,
   * not in that of the decoding that made room for it.
   */
  public acquire(start: () => void) {
    if (this.active < this.size) {
      this.active++;
      return start();
    }
    const resource = new AsyncResource('NodeBodyParserDecoder');
    this.waiting.push(() => resource.runInAsyncScope(start));
  }

  public release() {
    const start = this.waiting.shift();
    if (start) {
      // The slot passes on as it is
      start();
    } else {
      this.active--;
    }
  }
}

const decoderSlots = new DecoderSlots(MAX_ACTIVE_DECODERS);

/**
 * Decompresses a body read off the request in full, up to `limit` bytes of
 * output, once a decoder slot is free.
 *
 * The request is not piped into the decoder: a stream queues what is written
 * to it chunk by chunk, so whatever the client sends faster than the decoder
 * consumes would wait there (and in the request the pipe pauses) as one
 * Buffer per chunk. See `BodyChunks`.
 */
function decompress(
  createDecoder: () => Transform,
  compressed: Buffer,
  limit: number,
  callback: (error: Error | null, buffer?: Buffer) => void,
) {
  decoderSlots.acquire(() => {
    const decoder = createDecoder();
    const chunks = new BodyChunks();
    let received = 0;
    let finished = false;

    const done = (error: Error | null) => {
      if (finished) {
        return;
      }
      finished = true;
      decoder.destroy();
      decoderSlots.release();
      if (error) {
        chunks.clear();
        return callback(error);
      }
      callback(null, chunks.toBuffer());
    };
    decoder.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > limit) {
        return done(
          createHttpError(413, 'request entity too large', 'entity.too.large', {
            limit,
            received,
          }),
        );
      }
      chunks.push(chunk);
    });
    decoder.on('end', () => done(null));
    // Stays for good: an "error" event with no listener would crash the process
    decoder.on('error', (error: Error) =>
      done(createHttpError(400, error.message, 'stream.error', {}, Error)),
    );
    decoder.end(compressed);
  });
}

// See `BodyChunks`
const CHUNK_RUN_LENGTH = 256;
const LARGE_CHUNK_SIZE = 1024;

/**
 * The chunks of a body, kept until it ends. The client decides how a body is
 * cut (down to one byte per chunk with chunked transfer encoding), and each
 * chunk is a Buffer of its own, which takes a few hundred bytes of memory
 * whatever it holds. Every run of `CHUNK_RUN_LENGTH` chunks is therefore
 * merged into one Buffer as soon as it is complete, so that a pending body
 * takes memory for its size, which the limit bounds, rather than for its
 * number of chunks. A run whose chunks average `LARGE_CHUNK_SIZE` bytes or
 * more is kept as it is, as merging it would save little: bodies that come
 * in socket-sized chunks are not copied more than before.
 *
 * @internal
 */
export class BodyChunks {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  // The chunks at the end of `chunks` not looked at for merging yet, and
  // their size
  private unmerged = 0;
  private unmergedSize = 0;

  /** The number of Buffers held. */
  public get count() {
    return this.chunks.length;
  }

  public push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    this.unmergedSize += chunk.length;
    if (++this.unmerged === CHUNK_RUN_LENGTH) {
      if (this.unmergedSize < CHUNK_RUN_LENGTH * LARGE_CHUNK_SIZE) {
        this.chunks.push(
          Buffer.concat(this.chunks.splice(-this.unmerged), this.unmergedSize),
        );
      }
      this.unmerged = 0;
      this.unmergedSize = 0;
    }
  }

  /** The whole body. */
  public toBuffer(): Buffer {
    return this.chunks.length === 1
      ? this.chunks[0]
      : Buffer.concat(this.chunks, this.size);
  }

  /** Lets go of the chunks. */
  public clear() {
    this.chunks.length = 0;
    this.size = 0;
    this.unmerged = 0;
    this.unmergedSize = 0;
  }
}

/**
 * Reads the whole (decompressed) body, enforcing the size limit, then calls
 * `parse` with it. Requests without a body, or whose content type the parser
 * does not handle, are passed on untouched without any work.
 */
function createReader(
  options: ReaderOptions,
  parse: (buffer: Buffer, charset: string, req: IncomingMessage) => unknown,
  name: string,
): Middleware {
  const reader: Middleware = (req, res, next) => {
    // Nothing to read, already read by another parser, a client that went
    // away, or not our type
    if (
      !hasBody(req) ||
      req.readableEnded ||
      req.destroyed ||
      req.body !== undefined ||
      !options.matchesType(req)
    ) {
      return next();
    }
    // The events of the body are emitted in the async context of the socket.
    // Bound to the context the request reached the parser in, `next` keeps an
    // AsyncLocalStorage store a request hook or a middleware entered, as
    // body-parser and Fastify do
    next = bindAsyncScope(next, name);
    // An empty charset parameter gets the default too, as with body-parser
    const charset = getCharset(req) || options.defaultCharset;
    if (options.isValidCharset && !options.isValidCharset(charset)) {
      return next(
        createHttpError(
          415,
          `unsupported charset "${charset.toUpperCase()}"`,
          'charset.unsupported',
          { charset },
        ),
      );
    }

    const contentLength = req.headers['content-length'];
    const length =
      contentLength !== undefined ? parseInt(contentLength, 10) : undefined;
    const limit = options.limit;
    let createDecoder: (() => Transform) | undefined;
    try {
      createDecoder = getDecoderFactory(req, options.inflate);
    } catch (error) {
      return dump(req, () => next(error));
    }
    // Bounds the bytes as sent: the body itself, or its compressed form
    const readLimit = createDecoder ? getCompressedLimit(limit) : limit;
    if (length !== undefined && length > readLimit) {
      return dump(req, () =>
        next(
          createHttpError(413, 'request entity too large', 'entity.too.large', {
            expected: length,
            length,
            limit,
          }),
        ),
      );
    }

    const chunks = new BodyChunks();
    let received = 0;
    let finished = false;

    const cleanup = () => {
      finished = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
    };
    const fail = (error: Error) => {
      if (finished) {
        return;
      }
      cleanup();
      // Of no use anymore, while dump() waits for the client to end the body
      chunks.clear();
      dump(req, () => next(error));
    };
    const onData = (chunk: Buffer) => {
      received += chunk.length;
      if (received > readLimit) {
        return fail(
          createHttpError(413, 'request entity too large', 'entity.too.large', {
            limit,
            received,
          }),
        );
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (finished) {
        return;
      }
      cleanup();
      if (length !== undefined && received !== length) {
        return next(
          createHttpError(
            400,
            'request size did not match content length',
            'request.size.invalid',
            { expected: length, length, received },
          ),
        );
      }
      const content = chunks.toBuffer();
      if (!createDecoder) {
        return onBody(content);
      }
      // The body is complete: it goes to the decoder whole, in a single write
      chunks.clear();
      decompress(createDecoder, content, limit, (error, buffer) =>
        error ? next(error) : onBody(buffer!),
      );
    };
    const onBody = (buffer: Buffer) => {
      if (options.verify) {
        try {
          options.verify(req, res, buffer, charset);
        } catch (error) {
          return next(toVerifyError(error, buffer));
        }
      }
      try {
        req.body = parse(buffer, charset, req);
      } catch (error) {
        return next(error);
      }
      next();
    };
    const aborted = () =>
      createHttpError(400, 'request aborted', 'request.aborted', {
        code: 'ECONNABORTED',
        expected: length,
        length,
        received,
      });
    const onError = (error: Error) =>
      fail(
        // Node.js destroys the request with an "aborted" error when the
        // client goes away mid-body
        req.destroyed && !req.complete
          ? aborted()
          : createHttpError(400, error.message, 'stream.error', {}, Error),
      );
    const onClose = () => {
      if (!req.complete) {
        fail(aborted());
      }
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  };
  // The adapter recognizes the default parsers by name (see
  // "registerParserMiddleware()")
  Object.defineProperty(reader, 'name', { value: name });
  return reader;
}

/**
 * Same as `AsyncResource.bind(next)`: `next` runs in the async context of this
 * call. `bind()` also defines a deprecated `asyncResource` accessor on the
 * function it returns, which makes it about 25 times slower (as in the
 * interceptors of @nestjs/core).
 */
function bindAsyncScope(
  next: (err?: any) => void,
  type: string,
): (err?: any) => void {
  const resource = new AsyncResource(type);
  return err => resource.runInAsyncScope(next, undefined, err);
}

// As with body-parser: a status the error carries wins over the 403
function toVerifyError(error: unknown, buffer: Buffer) {
  const failure =
    error instanceof Error
      ? error
      : new Error(String(error ?? 'verify failed'));
  const errorStatus =
    (failure as any).status || (failure as any).statusCode || 403;
  const status = errorStatus >= 400 && errorStatus < 600 ? errorStatus : 403;
  return Object.assign(failure, {
    status,
    statusCode: status,
    expose: status < 500,
    type: (failure as any).type || 'entity.verify.failed',
    body: buffer,
  });
}

/**
 * Reads off the rest of the request, so that the connection can be reused,
 * then calls `callback` once, also when the client goes away.
 */
function dump(req: IncomingMessage, callback: () => void) {
  // Ended, or destroyed (a client abort, whose "close" has already fired)
  if (req.readableEnded || req.destroyed) {
    return callback();
  }
  let called = false;
  const done = () => {
    if (!called) {
      called = true;
      callback();
    }
  };
  req.on('end', done);
  req.on('error', done);
  req.on('close', done);
  req.resume();
}

function getPoisoningActions(options?: NodePrototypePoisoningOptions) {
  return {
    protoAction: options?.onProtoPoisoning ?? 'error',
    constructorAction: options?.onConstructorPoisoning ?? 'error',
  };
}

function toParseError(error: Error, text: string) {
  return Object.assign(error, {
    status: 400,
    statusCode: 400,
    expose: true,
    type: 'entity.parse.failed',
    body: text,
  });
}

function decode(buffer: Buffer, charset: string): string {
  switch (charset) {
    case 'utf-8':
    case 'utf8': {
      const text = buffer.toString('utf8');
      // Without the byte order mark, as body-parser (and TextDecoder) do
      return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    }
    case 'us-ascii':
    case 'ascii':
    case 'latin1':
    case 'iso-8859-1':
      return buffer.toString('latin1');
    case 'utf-16':
    case 'utf16':
      return new TextDecoder(detectUtf16Encoding(buffer)).decode(buffer);
    default: {
      let decoder: TextDecoder;
      try {
        decoder = new TextDecoder(charset);
      } catch {
        throw createHttpError(
          415,
          `unsupported charset "${charset.toUpperCase()}"`,
          'charset.unsupported',
          { charset },
        );
      }
      return decoder.encoding === 'windows-1252'
        ? decodeWindows1252(buffer)
        : decoder.decode(buffer);
    }
  }
}

/**
 * Byte order of a "utf-16" body, as iconv-lite (body-parser) picks it: from
 * the byte order mark, or else from the first 100 characters, counting the
 * ASCII ones as either order would read them; little-endian when undecided.
 */
function detectUtf16Encoding(buffer: Buffer): 'utf-16le' | 'utf-16be' {
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      return 'utf-16le';
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      return 'utf-16be';
    }
  }
  let asciiLE = 0;
  let asciiBE = 0;
  const end = Math.min(buffer.length - 1, 200);
  for (let i = 0; i < end; i += 2) {
    if (buffer[i] === 0 && buffer[i + 1] !== 0) {
      asciiBE++;
    }
    if (buffer[i] !== 0 && buffer[i + 1] === 0) {
      asciiLE++;
    }
  }
  return asciiBE > asciiLE ? 'utf-16be' : 'utf-16le';
}

// Characters of bytes 0x80-0x9F in windows-1252 (the rest match latin1)
const WINDOWS_1252_HIGH =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const C1_CONTROLS = /[\x80-\x9f]/g;

// Some Node.js 22 and 24 releases (e.g. 22.15, 24.4) decode windows-1252, and
// the labels mapped to it such as "cp1252", as ISO-8859-1 in TextDecoder
function decodeWindows1252(buffer: Buffer): string {
  return buffer
    .toString('latin1')
    .replace(C1_CONTROLS, char =>
      WINDOWS_1252_HIGH.charAt(char.charCodeAt(0) - 0x80),
    );
}

function firstNonWhitespaceChar(text: string): string | undefined {
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    // space, \t, \n, \r and the UTF-8 byte order mark
    if (
      char !== 32 &&
      char !== 9 &&
      char !== 10 &&
      char !== 13 &&
      char !== 0xfeff
    ) {
      return text[i];
    }
  }
  return undefined;
}

function toReaderOptions(
  options: NodeBodyParserOptions | undefined,
  defaultType: string,
  defaultCharset = 'utf-8',
  isValidCharset?: (charset: string) => boolean,
): ReaderOptions {
  return {
    limit: parseLimit(options?.limit),
    inflate: options?.inflate !== false,
    matchesType: createTypeMatcher(options?.type, defaultType),
    verify: options?.verify,
    isValidCharset,
    defaultCharset,
  };
}

/**
 * Parses `application/json` bodies into `req.body`. Behaves like
 * `bodyParser.json()`: strict by default, an empty body gives `{}`, and
 * invalid JSON is rejected with a `SyntaxError` carrying `status: 400`.
 *
 * @publicApi
 */
export function json(options?: NodeJsonParserOptions): Middleware {
  const strict = options?.strict !== false;
  const reviver = options?.reviver;
  const poisoningActions = getPoisoningActions(options);
  return createReader(
    toReaderOptions(options, 'application/json', 'utf-8', charset =>
      charset.startsWith('utf-'),
    ),
    (buffer, charset) => {
      const text = decode(buffer, charset);
      if (text.length === 0) {
        // An empty body is a common client-side mistake
        return {};
      }
      const first = firstNonWhitespaceChar(text);
      if (strict && first !== '{' && first !== '[') {
        throw createHttpError(
          400,
          first === undefined
            ? 'Unexpected end of JSON input'
            : `Unexpected token '${first}', "${text.slice(0, 20)}" is not valid JSON`,
          'entity.parse.failed',
          { body: text },
          SyntaxError,
        );
      }
      try {
        // JSON.parse(), then a scan for "__proto__" and "constructor" keys
        // only when the text contains one (the parser Fastify uses)
        return secureJson.parse(text, reviver, poisoningActions);
      } catch (error) {
        throw toParseError(error, text);
      }
    },
    'jsonParser',
  );
}

// A "__proto__" segment in a key "qs" parses with brackets ("a[__proto__]")
const PROTO_KEY = /(?:^|\[)__proto__(?:$|[[\]])/;

/**
 * Parses `application/x-www-form-urlencoded` bodies into `req.body`, with
 * `qs` (nested objects and arrays with `extended: true`), like
 * `bodyParser.urlencoded()`.
 *
 * @publicApi
 */
export function urlencoded(options?: NodeUrlencodedParserOptions): Middleware {
  const extended = options?.extended === true;
  const poisoningActions = getPoisoningActions(options);
  const scanForPoisoning =
    extended &&
    (poisoningActions.protoAction !== 'ignore' ||
      poisoningActions.constructorAction !== 'ignore');
  let parameterLimit = options?.parameterLimit ?? 1000;
  if (isNaN(parameterLimit) || parameterLimit < 1) {
    throw new TypeError('option parameterLimit must be a positive number');
  }
  if (Number.isFinite(parameterLimit)) {
    parameterLimit = parameterLimit | 0;
  }
  let depth = extended ? (options?.depth ?? 32) : 0;
  if (isNaN(depth) || depth < 0) {
    throw new TypeError('option depth must be a zero or a positive number');
  }
  const defaultCharset = options?.defaultCharset || 'utf-8';
  if (defaultCharset !== 'utf-8' && defaultCharset !== 'iso-8859-1') {
    throw new TypeError(
      'option defaultCharset must be either utf-8 or iso-8859-1',
    );
  }
  if (Number.isFinite(depth)) {
    depth = depth | 0;
  }
  // "qs" silently drops "__proto__" keys; with 'error', reject them as the
  // JSON parser does
  const rejectProtoKeys = poisoningActions.protoAction === 'error';
  // The array slots of the body being parsed (see "countArraySlots()")
  let arraySlots: ArraySlots | undefined;
  const decoder = (
    value: string,
    defaultDecoder: (value: string, ...args: any[]) => string,
    charset: string,
    type: 'key' | 'value',
  ) => {
    // The decoder of "qs" replaces "+" and calls decodeURIComponent() for
    // every key and value, which leaves one without "%" or "+" unchanged
    const decoded =
      value.indexOf('%') === -1 && value.indexOf('+') === -1
        ? value
        : defaultDecoder(value, defaultDecoder, charset);
    if (
      rejectProtoKeys &&
      type === 'key' &&
      (extended ? PROTO_KEY.test(decoded) : decoded === '__proto__')
    ) {
      throw new SyntaxError('Object contains forbidden prototype property');
    }
    if (arraySlots && type === 'key') {
      countArraySlots(decoded, arraySlots);
    }
    return decoded;
  };
  return createReader(
    toReaderOptions(
      options,
      'application/x-www-form-urlencoded',
      defaultCharset,
      charset => charset === 'utf-8' || charset === 'iso-8859-1',
    ),
    (buffer, charset) => {
      const text = decode(buffer, charset);
      let parameterCount = 1;
      // As body-parser counts them: indexOf() jumps from one "&" to the next,
      // several times faster than a loop over every character
      for (let i = text.indexOf('&'); i !== -1; i = text.indexOf('&', i + 1)) {
        if (++parameterCount > parameterLimit) {
          throw createHttpError(
            413,
            'too many parameters',
            'parameters.too.many',
          );
        }
      }
      if (extended) {
        arraySlots = {
          maxIndexByPrefix: new Map(),
          count: 0,
          limit:
            ARRAY_SLOTS_PER_PARAMETER *
            Math.max(100, Math.min(1000, parameterLimit), parameterCount),
        };
      }
      try {
        const body = qs.parse(text, {
          allowPrototypes: true,
          arrayLimit: extended ? Math.max(100, parameterCount) : parameterCount,
          depth,
          charset: charset === 'iso-8859-1' ? 'iso-8859-1' : 'utf-8',
          charsetSentinel: options?.charsetSentinel,
          interpretNumericEntities: options?.interpretNumericEntities,
          decoder,
          parameterLimit,
          strictDepth: true,
        });
        // "qs" drops "__proto__" keys, but nests "constructor[prototype][x]"
        // like the JSON payload the JSON parser rejects
        return scanForPoisoning
          ? secureJson.scan(body, poisoningActions)
          : body;
      } catch (error) {
        if (error instanceof SyntaxError) {
          throw toParseError(error, text);
        }
        if (error instanceof RangeError) {
          throw createHttpError(
            400,
            'The input exceeded the depth',
            'querystring.parse.rangeError',
          );
        }
        throw error;
      } finally {
        arraySlots = undefined;
      }
    },
    'urlencodedParser',
  );
}

/**
 * How many array slots a form may make "qs" allocate, per parameter. An index
 * such as `a[999]` makes an array of 1000 slots, and each nested index
 * (`a[999][999]`) another one, so a few short keys could otherwise allocate far
 * more memory than the body takes. A short form gets the slots of one with
 * `parameterLimit` parameters (at least 100, at most 1000), as each list keyed
 * by ids, such as `price[5001]`, can take 1025.
 */
const ARRAY_SLOTS_PER_PARAMETER = 100;

// Past this index V8 keeps the elements of an array or object sparse
const SPARSE_INDEX = 1024;

interface ArraySlots {
  /** The highest index counted under each key prefix. */
  maxIndexByPrefix: Map<string, number>;
  count: number;
  limit: number;
}

/**
 * Counts the array slots the numeric segments of a decoded key make "qs"
 * allocate: a container (the part of the key before a segment) holds as many
 * slots as its highest index plus one, whichever keys name it. Throws a 413
 * once the body asks for more than its limit.
 */
function countArraySlots(key: string, slots: ArraySlots) {
  for (
    let open = key.indexOf('[');
    open !== -1;
    open = key.indexOf('[', open + 1)
  ) {
    const close = key.indexOf(']', open);
    if (close === -1) {
      return;
    }
    const segment = key.slice(open + 1, close);
    const index = parseInt(segment, 10);
    if (Number.isNaN(index) || String(index) !== segment) {
      continue;
    }
    const prefix = key.slice(0, open);
    const counted = slots.maxIndexByPrefix.get(prefix) ?? -1;
    const highest = Math.min(index, SPARSE_INDEX);
    if (highest > counted) {
      slots.count += highest - counted;
      slots.maxIndexByPrefix.set(prefix, highest);
      if (slots.count > slots.limit) {
        throw createHttpError(
          413,
          'too many array elements',
          'parameters.too.many',
        );
      }
    }
  }
}

/**
 * Reads `text/plain` bodies into `req.body` as a string, like
 * `bodyParser.text()`.
 *
 * @publicApi
 */
export function text(options?: NodeTextParserOptions): Middleware {
  return createReader(
    toReaderOptions(options, 'text/plain', options?.defaultCharset ?? 'utf-8'),
    (buffer, charset) => decode(buffer, charset),
    'textParser',
  );
}

/**
 * Reads `application/octet-stream` bodies into `req.body` as a `Buffer`, like
 * `bodyParser.raw()`.
 *
 * @publicApi
 */
export function raw(options?: NodeBodyParserOptions): Middleware {
  return createReader(
    toReaderOptions(options, 'application/octet-stream'),
    buffer => buffer,
    'rawParser',
  );
}
