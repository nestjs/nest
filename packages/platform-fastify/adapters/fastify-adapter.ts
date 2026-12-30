/* eslint-disable @typescript-eslint/no-floating-promises */
import {
  FastifyCorsOptions,
  FastifyCorsOptionsDelegateCallback,
} from '@fastify/cors';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  type NestApplicationOptions,
  type RawBodyRequest,
  type RequestMethod,
  StreamableFile,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import {
  FastifyBaseLogger,
  FastifyBodyParser,
  FastifyError,
  FastifyInstance,
  FastifyPluginAsync,
  FastifyPluginCallback,
  FastifyRegister,
  FastifyReply,
  FastifyRequest,
  FastifyServerOptions,
  HTTPMethods,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerBase,
  RawServerDefault,
  RequestGenericInterface,
  RouteGenericInterface,
  RouteOptions,
  RouteShorthandOptions,
  fastify,
} from 'fastify';
import Reply from 'fastify/lib/reply.js';
import fastifySymbols from 'fastify/lib/symbols.js';
import type * as http from 'http';
import * as http2 from 'http2';
import * as https from 'https';
import { contentType as lookupContentType } from 'mime-types';
import * as net from 'net';
import {
  InjectOptions,
  Chain as LightMyRequestChain,
  Response as LightMyRequestResponse,
} from 'light-my-request';
import { parse, pathToRegexp, type Token } from 'path-to-regexp';
import { Duplex, finished, Readable, Transform } from 'stream';
import { types } from 'util';
import middie from '@fastify/middie';
import {
  type SecurityRequestHook,
  type VersionValue,
  loadPackage,
  tryLoadPackage,
  isFunction,
  isNil,
  isObject,
  isString,
  isUndefined,
  stripEndSlash,
} from '@nestjs/common/internal';
import { AbstractHttpAdapter } from '@nestjs/core';
import { LegacyRouteConverter } from '@nestjs/core/internal';
import { getMediaTypeVersion } from './utils/get-media-type-version.util.js';
import { onResponseClose } from './utils/on-response-close.util.js';
const { kErrorHandler, kReply, kReplySerializer, kRouteContext } =
  fastifySymbols;
// Fastify uses `fast-querystring` internally to quickly parse URL query strings.
import { parse as querystringParse } from 'fast-querystring';
import urlSanitizer from 'find-my-way/lib/url-sanitizer.js';
import {
  FASTIFY_ROUTE_CONFIG_METADATA,
  FASTIFY_ROUTE_CONSTRAINTS_METADATA,
  FASTIFY_ROUTE_SCHEMA_METADATA,
} from '../constants.js';
import {
  FastifyMultipartOptions,
  FastifyStaticOptions,
  FastifyViewOptions,
} from '../interfaces/external/index.js';
import {
  type NestFastifyApplication,
  NestFastifyBodyParserOptions,
  NestFastifyListenOptions,
} from '../interfaces/index.js';
const { safeDecodeURI } = urlSanitizer;
// Not imported, as Node.js would then load undici too (see `getHttpModule()` of
// `@nestjs/core`)
const { STATUS_CODES } = process.getBuiltinModule('http');

// The HTTP methods Nest routes requests for (see `RequestMethod`) that a
// Fastify instance does not support until they are added to it.
const NON_DEFAULT_HTTP_METHODS = [
  'SEARCH',
  'PROPFIND',
  'PROPPATCH',
  'MKCOL',
  'COPY',
  'MOVE',
  'LOCK',
  'UNLOCK',
];

const MISSING_MULTIPART_PACKAGE_MESSAGE =
  'The "@fastify/multipart" package is missing. Please, make sure to install it (npm i @fastify/multipart) ' +
  'to use the file upload interceptors from "@nestjs/platform-fastify/multipart".';

function isFastifyMultipartPlugin(plugin: unknown): boolean {
  const fn = (plugin as { default?: unknown })?.default ?? plugin;
  return (
    typeof fn === 'function' &&
    ((fn as any)[Symbol.for('plugin-meta')]?.name === '@fastify/multipart' ||
      fn.name === 'fastifyMultipart')
  );
}

// Covers "application/json" and the "+json" structured syntax suffix (RFC 6839),
// e.g. "application/problem+json", with or without parameters.
function isJsonContentType(contentType: string): boolean {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return (
    mediaType.startsWith('application/json') || mediaType.endsWith('+json')
  );
}

// A custom error body need not have a "statusCode" of its own. Fastify sends
// streams, Responses and binary data as they are, and other objects through
// the serializer of `reply.serializer()`. Without one, it answers 500 for an
// object sent with a non-JSON Content-Type.
function isErrorBody(
  body: any,
  statusCode: number | undefined,
  reply: any,
): boolean {
  if (body?.statusCode >= HttpStatus.BAD_REQUEST) {
    return true;
  }
  return (
    !isNil(statusCode) &&
    statusCode >= HttpStatus.BAD_REQUEST &&
    isObject(body) &&
    !isFunction((body as any).pipe) &&
    !isFunction((body as any).getReader) &&
    Object.prototype.toString.call(body) !== '[object Response]' &&
    !ArrayBuffer.isView(body) &&
    isNil(reply[kReplySerializer])
  );
}

type FastifyAdapterBaseOptions<
  Server extends RawServerBase = RawServerDefault,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
> = FastifyServerOptions<Server, Logger> & {
  skipMiddie?: boolean;
  /**
   * Controls the "@fastify/multipart" plugin (an optional peer dependency),
   * which the upload interceptors from "@nestjs/platform-fastify/multipart"
   * require.
   *
   * - unset (default): the adapter registers the plugin when an upload
   *   interceptor is used, unless it is already registered.
   * - an object: plugin options (e.g. `limits`); the plugin is registered
   *   when the application initializes.
   * - `true`: the same, with the plugin defaults.
   * - `false`: the adapter never registers the plugin.
   */
  multipart?: boolean | FastifyMultipartOptions;
};

type FastifyHttp2SecureOptions<
  Server extends http2.Http2SecureServer,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
> = FastifyAdapterBaseOptions<Server, Logger> & {
  http2: true;
  https: http2.SecureServerOptions;
};

type FastifyHttp2Options<
  Server extends http2.Http2Server,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
> = FastifyAdapterBaseOptions<Server, Logger> & {
  http2: true;
  http2SessionTimeout?: number;
};

type FastifyHttpsOptions<
  Server extends https.Server,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
> = FastifyAdapterBaseOptions<Server, Logger> & {
  https: https.ServerOptions;
};

type FastifyHttpOptions<
  Server extends http.Server,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
> = FastifyAdapterBaseOptions<Server, Logger> & {
  http: http.ServerOptions;
};

type VersionedRoute<TRequest, TResponse> = ((
  req: TRequest,
  res: TResponse,
  next: Function,
) => Function) & {
  version: VersionValue;
  versioningOptions: VersioningOptions;
};

/**
 * The following type assertion is valid as we enforce "middie" plugin registration
 * which enhances the FastifyRequest.RawRequest with the "originalUrl" property.
 * ref https://github.com/fastify/middie/pull/16
 * ref https://github.com/fastify/fastify/pull/559
 */
type FastifyRawRequest<TServer extends RawServerBase> =
  RawRequestDefaultExpression<TServer> & { originalUrl?: string };

/**
 * The characters that stay percent-encoded in the path the router (and
 * `sanitizeUrl()`) decodes with `safeDecodeURI()`, and their escapes. "/" is
 * left out: "%2F" never stands for a "/" of a route path.
 */
const RESERVED_CHARACTERS = /[#$%&+,:;=?@]/;
const RESERVED_ESCAPES = /%(?:2[3-6bc]|3[abdf]|40)/gi;

// find-my-way reads a parameter name up to the next "(", "-", "." or "/",
// path-to-regexp only as long as it is an identifier
const FIND_MY_WAY_NAME_ENDS = '(-./';

// Marks, in the route config, the routes whose handler
// `requireNonEmptyParams()` wraps.
const EMPTY_PARAMS_GUARD = Symbol('nest.fastify.emptyParamsGuard');

/**
 * The source of a RegExp for path-to-regexp tokens that also matches the
 * paths in which a parameter is empty, as "find-my-way" does. The wildcard
 * is left as path-to-regexp reads it.
 */
function toEmptyParamsSource(tokens: Token[]): string {
  let source = '';
  for (const token of tokens) {
    if (token.type === 'text') {
      source += token.value.replace(/[.+*?^${}()[\]|/\\]/g, '\\$&');
    } else if (token.type === 'group') {
      source += `(?:${toEmptyParamsSource(token.tokens)})?`;
    } else if (token.type === 'wildcard') {
      source += '[^]+';
    } else {
      source += '[^/]*';
    }
  }
  return source;
}

/**
 * Whether the source of a path-to-regexp RegExp keeps some text with a cased
 * letter out of a parameter or wildcard, in a negative lookahead or a negated
 * character class, which then depends on the "i" flag of the RegExp.
 */
function hasCaseFoldedExclusion(source: string): boolean {
  const exclusions = source.match(
    /\(\?!(?:\\.|[^)\\])*\)|\[\^(?:\\.|[^\]\\])*\]/g,
  );
  return !!exclusions?.some(
    exclusion => exclusion.toLowerCase() !== exclusion.toUpperCase(),
  );
}

function hasParam(tokens: Token[]): boolean {
  return tokens.some(token =>
    token.type === 'group' ? hasParam(token.tokens) : token.type === 'param',
  );
}
const PATH_TO_REGEXP_NAME =
  /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

/**
 * The first parameter name of a route path (find-my-way syntax) that
 * find-my-way reads otherwise than path-to-regexp: ":lat,:lng" is one
 * parameter, "lat,:lng", for find-my-way, and two for path-to-regexp.
 */
function getMisreadParamName(path: string): string | undefined {
  for (let i = 0; i < path.length; i++) {
    if (path[i] !== ':') {
      continue;
    }
    if (path[i + 1] === ':') {
      // "::" is an escaped colon
      i++;
      continue;
    }
    let end = i + 1;
    while (end < path.length && !FIND_MY_WAY_NAME_ENDS.includes(path[end])) {
      end++;
    }
    const name = path.slice(i + 1, end);
    if (!PATH_TO_REGEXP_NAME.test(name)) {
      return name;
    }
    i = end - 1;
  }
  return undefined;
}

/**
 * Whether the router compares some text of a path (path-to-regexp tokens)
 * with another form of the request path than `sanitizeUrl()` returns. It
 * decodes the reserved characters of a segment before it matches the text
 * that follows a parameter there (the "@" of ":user-avatar@2x.png" matches
 * "%40"), and it reaches a "%" only as "%25" ("%2525" in such a segment).
 */
function hasTextDecodedByRouter(
  tokens: Token[],
  segment = { hasParam: false },
): boolean {
  for (const token of tokens) {
    if (token.type === 'group') {
      // The segment may go on with or without the group
      const { hasParam } = segment;
      if (hasTextDecodedByRouter(token.tokens, segment)) {
        return true;
      }
      segment.hasParam ||= hasParam;
    } else if (token.type === 'text') {
      const slashIndex = token.value.indexOf('/');
      const segmentText =
        slashIndex === -1 ? token.value : token.value.slice(0, slashIndex);
      if (
        token.value.includes('%') ||
        (segment.hasParam && RESERVED_CHARACTERS.test(segmentText))
      ) {
        return true;
      }
      segment.hasParam &&= slashIndex === -1;
    } else {
      segment.hasParam = true;
    }
  }
  return false;
}

/**
 * @publicApi
 */
export class FastifyAdapter<
  TServer extends RawServerBase = RawServerDefault,
  TRawRequest extends FastifyRawRequest<TServer> = FastifyRawRequest<TServer>,
  TRawResponse extends RawReplyDefaultExpression<TServer> =
    RawReplyDefaultExpression<TServer>,
  TRequest extends FastifyRequest<
    RequestGenericInterface,
    TServer,
    TRawRequest
  > = FastifyRequest<RequestGenericInterface, TServer, TRawRequest>,
  TReply extends FastifyReply<
    RouteGenericInterface,
    TServer,
    TRawRequest,
    TRawResponse
  > = FastifyReply<RouteGenericInterface, TServer, TRawRequest, TRawResponse>,
  TInstance extends FastifyInstance<TServer, TRawRequest, TRawResponse> =
    FastifyInstance<TServer, TRawRequest, TRawResponse>,
> extends AbstractHttpAdapter<TServer, TRequest, TReply> {
  declare protected readonly __nestApplicationType: NestFastifyApplication<TServer>;
  protected readonly logger = new Logger(FastifyAdapter.name);
  declare protected readonly instance: TInstance;
  protected _pathPrefix?: string;

  private readonly openConnections = new Set<Duplex>();
  private isClosing = false;
  private isShuttingDown = false;
  private return503OnClosing = false;
  private _isParserRegistered: boolean;
  // Fastify's `hasContentTypeParser('application/json')` is always true (built-in
  // parser), so the types registered through `useBodyParser()` are tracked here.
  private readonly registeredContentTypes = new Set<string | RegExp>();
  private onRequestHook?: (
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ) => void | Promise<void>;
  private onResponseHook?: (
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ) => void | Promise<void>;
  private securityHook?: SecurityRequestHook<TRequest>;
  // The request hook `@fastify/cors` adds for `app.enableCors()`, which the
  // constructor's hook runs (see `enableCors()`)
  private corsHook?: (
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ) => void;
  private isMiddieRegistered: boolean;
  private multipartMode: 'auto' | 'eager' | 'off' = 'auto';
  private multipartOptions: FastifyMultipartOptions = {};
  private isMultipartRequested = false;
  private pendingMiddlewares: Array<{ args: any[] }> = [];
  // The encapsulated contexts created since middie was registered (see
  // `registerMiddie()`), or since the adapter was created with `skipMiddie`
  private readonly middieContexts: TInstance[] = [];
  private versioningOptions?: VersioningOptions;
  // Exceptions thrown by the extractor of custom versioning, by raw request
  private readonly versionExtractorErrors = new WeakMap<object, unknown>();
  // The raw requests the router matched with an empty route parameter, for a
  // route `requireNonEmptyParams()` does not guard (see
  // `hasUnguardedEmptyRouteParam()`).
  private readonly emptyParamRequests = new WeakSet<object>();
  private readonly versionConstraint = {
    name: 'version',
    validate(value: unknown) {
      if (!isString(value) && !Array.isArray(value)) {
        throw new Error(
          'Version constraint should be a string or an array of strings.',
        );
      }
    },
    storage() {
      const versions = new Map<string, unknown>();
      return {
        get(version: string | Array<string>) {
          if (Array.isArray(version)) {
            return versions.get(version.find(v => versions.has(v))!) || null;
          }
          return versions.get(version) || null;
        },
        set(versionOrVersions: string | Array<string>, store: unknown) {
          const storeVersionConstraint = (version: string) =>
            versions.set(version, store);
          if (Array.isArray(versionOrVersions))
            versionOrVersions.forEach(storeVersionConstraint);
          else storeVersionConstraint(versionOrVersions);
        },
        del(version: string | Array<string>) {
          if (Array.isArray(version)) {
            version.forEach(v => versions.delete(v));
          } else {
            versions.delete(version);
          }
        },
        empty() {
          versions.clear();
        },
      };
    },
    deriveConstraint: (req: FastifyRequest) => {
      // Media Type (Accept Header) Versioning Handler
      if (this.versioningOptions?.type === VersioningType.MEDIA_TYPE) {
        const MEDIA_TYPE_HEADER = 'Accept';
        const acceptHeaderValue: string | string[] | undefined =
          req.headers?.[MEDIA_TYPE_HEADER] ||
          req.headers?.[MEDIA_TYPE_HEADER.toLowerCase()];

        const headerVersion = getMediaTypeVersion(
          acceptHeaderValue,
          this.versioningOptions.key,
        );

        return isUndefined(headerVersion)
          ? VERSION_NEUTRAL // No version was supplied
          : headerVersion;
      }
      // Header Versioning Handler
      else if (this.versioningOptions?.type === VersioningType.HEADER) {
        const customHeaderVersionParameter: string | string[] | undefined =
          req.headers?.[this.versioningOptions.header] ||
          req.headers?.[this.versioningOptions.header.toLowerCase()];

        return isUndefined(customHeaderVersionParameter)
          ? VERSION_NEUTRAL // No version was supplied
          : customHeaderVersionParameter;
      }
      // Custom Versioning Handler
      else if (this.versioningOptions?.type === VersioningType.CUSTOM) {
        try {
          const version = this.versioningOptions.extractor(req);
          return isUndefined(version) ||
            (Array.isArray(version) && !version.length)
            ? VERSION_NEUTRAL // No version was supplied
            : version;
        } catch (err) {
          // Fastify routes the request, and so calls the extractor, before
          // anything could catch the exception. It is passed to the error
          // handler from an `onRequest` hook instead (see the constructor).
          this.versionExtractorErrors.set(req, err);
          return undefined;
        }
      }
      return undefined;
    },
    mustMatchWhenDerived: false,
  };

  get isParserRegistered(): boolean {
    return !!this._isParserRegistered;
  }

  constructor(
    instanceOrOptions?:
      | TInstance
      | FastifyHttp2Options<any>
      | FastifyHttp2SecureOptions<any>
      | FastifyHttpsOptions<any>
      | FastifyHttpOptions<any>
      | FastifyAdapterBaseOptions<TServer>,
  ) {
    super();

    const instance =
      instanceOrOptions && (instanceOrOptions as TInstance).server
        ? instanceOrOptions
        : fastify({
            // The router answers a malformed URL (400) or an over-long route
            // parameter (414) before any hook runs, so the security hook (see
            // `registerSecurityHook()`) runs here, for its headers.
            frameworkErrors: (
              error: FastifyError,
              request: FastifyRequest,
              reply: FastifyReply,
            ) => {
              try {
                this.securityHook?.(request as unknown as TRequest, reply.raw);
              } catch {
                // The request is rejected either way, and a throw here would
                // escape the router. `request.params` and `request.query`
                // are null, so a CSRF `exclude` predicate may throw.
              }
              reply.send(error);
            },
            ...(instanceOrOptions as FastifyServerOptions),
            routerOptions: {
              ...this.getTopLevelRouterOptions(
                instanceOrOptions as FastifyServerOptions,
              ),
              ...(instanceOrOptions as FastifyServerOptions)?.routerOptions,
              constraints: {
                ...(instanceOrOptions as FastifyServerOptions)?.constraints,
                ...(instanceOrOptions as FastifyServerOptions)?.routerOptions
                  ?.constraints,
                version: this.versionConstraint as any,
              },
            },
          });

    this.setInstance(instance);

    if ((instanceOrOptions as FastifyAdapterBaseOptions)?.skipMiddie) {
      this.isMiddieRegistered = true;
      // The application registers middie itself, at a time the adapter does
      // not know, so `registerMiddie()` never runs: the contexts are tracked
      // from the start instead (see `createMiddlewareFactory()`).
      this.trackMiddieContexts();
    }
    const multipart = (instanceOrOptions as FastifyAdapterBaseOptions)
      ?.multipart;
    if (multipart === false) {
      this.multipartMode = 'off';
    } else if (multipart) {
      this.multipartMode = 'eager';
      this.multipartOptions = multipart === true ? {} : { ...multipart };
    }

    // One hook for everything that has to run before Nest middleware, in
    // this order: the `setOnRequestHook()` hook, the `503` while shutting
    // down, the CORS hook, the security hook, the not-found handling of
    // request targets middleware cannot match, and the exception of custom
    // versioning. Fastify runs a hook per entry, so one hook costs less than
    // six on every request, and the steps that have nothing to do stay inline.
    // Each step stops the chain like a separate hook would: on an error, or
    // once the reply was sent.
    this.instance.addHook('onRequest', (request, reply, done) => {
      // Before middleware runs (see `createMiddlewareFactory()`).
      if (this.hasUnguardedEmptyRouteParam(request as TRequest)) {
        this.emptyParamRequests.add(request.raw);
      }
      if (this.onRequestHook) {
        this.runLifecycleHook(
          this.onRequestHook,
          request as TRequest,
          reply as TReply,
          (err?: Error) => {
            if (err) {
              done(err);
            } else if (!reply.sent) {
              this.runRequestSteps(request as TRequest, reply as TReply, done);
            }
          },
        );
      } else {
        this.runRequestSteps(request as TRequest, reply as TReply, done);
      }
    });

    this.instance.addHook('onResponse', (request, reply, done) => {
      if (this.onResponseHook) {
        this.runLifecycleHook(
          this.onResponseHook,
          request as TRequest,
          reply as TReply,
          done,
        );
      } else {
        done();
      }
    });

    this.instance.addHook('onSend', (request, reply, payload, done) =>
      this.closeConnectionOnShutdown(request, reply, payload, done),
    );
  }

  /**
   * An `onSend` hook: once the application shuts down, HTTP/1 replies sent
   * through Fastify close their connection (unless a handler set its own
   * `Connection` header), except when return503OnClosing is to answer the
   * requests that reuse it. A kept-alive connection would otherwise idle until
   * `keepAliveTimeout` (72 s by default), which closing the server waits for,
   * and the client would reuse a connection about to be closed. Fastify only
   * closes the connections of the requests that arrive once its own `close()`
   * runs. Also run by the replies around raw responses (see
   * `createReplyForRawResponse()`).
   */
  private readonly closeConnectionOnShutdown = (
    _request: unknown,
    reply: { raw: unknown },
    payload: unknown,
    done: (err: null, payload: unknown) => void,
  ) => {
    if (this.isShuttingDown && !this.return503OnClosing) {
      (reply.raw as http.ServerResponse).shouldKeepAlive = false;
    }
    done(null, payload);
  };

  /**
   * The steps of the constructor's `onRequest` hook after the
   * `setOnRequestHook()` hook. Never throws: an exception goes to `done()`,
   * as Fastify does for a hook that throws.
   */
  private runRequestSteps(
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ): void {
    // Fastify's own `return503OnClosing` only applies once `close()` runs,
    // which is after the shutdown hooks. Answers with the same body as
    // Fastify's own 503, so that clients get one response shape for the
    // whole shutdown.
    if (this.return503OnClosing && this.isShuttingDown) {
      try {
        if (request.raw.httpVersionMajor !== 2) {
          reply.header('Connection', 'close');
        }
        reply.code(503).send({
          error: 'Service Unavailable',
          message: 'Service Unavailable',
          statusCode: 503,
        });
      } catch (err) {
        done(err as Error);
      }
      return;
    }
    // The request hook of `app.enableCors()` (see `enableCors()`). Before the
    // security hook, so that its responses carry the CORS headers too, and a
    // preflight is answered before middleware, as on Express.
    if (this.corsHook) {
      try {
        this.corsHook(request, reply, (err?: Error) => {
          this.copyCorsHeadersToRaw(reply);
          if (err) {
            done(err);
          } else if (!reply.sent) {
            this.runLateRequestSteps(request, reply, done);
          }
        });
      } catch (err) {
        done(err as Error);
      }
      return;
    }
    this.runLateRequestSteps(request, reply, done);
  }

  private runLateRequestSteps(
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ): void {
    let error: Error | undefined;
    try {
      // The request hook of `app.enableCsrfProtection()` and
      // `app.useSecurityHeaders()` (see `registerSecurityHook()`). After the
      // `503` step, as on Express.
      if (this.securityHook) {
        error = this.securityHook(request, reply.raw) as
          FastifyError | undefined;
        if (error || reply.sent) {
          return done(error);
        }
      }
      // Passes requests whose target middleware cannot be matched against to
      // the not-found handler (see `isRoutableRequestTarget()`), after the
      // security hook so that the `404` carries its headers, as on Express.
      // A request the router did not match is already on its way to the
      // not-found handler.
      if (!request.is404 && !this.isRoutableRequestTarget(request.raw.url)) {
        reply.callNotFound();
        return;
      }
      // Passes an exception thrown by the extractor of custom versioning while
      // Fastify routed the request (see `versionConstraint`) to the error
      // handler, for matched and unmatched routes alike.
      if (this.versionExtractorErrors.has(request.raw)) {
        const err = this.versionExtractorErrors.get(request.raw);
        this.versionExtractorErrors.delete(request.raw);
        error =
          (err as Error) || new fastify.errorCodes.FST_ERR_SEND_UNDEFINED_ERR();
      }
    } catch (err) {
      error = err as Error;
    }
    done(error);
  }

  private runLifecycleHook(
    hook: (
      request: TRequest,
      reply: TReply,
      done: (err?: Error) => void,
    ) => void | Promise<void>,
    request: TRequest,
    reply: TReply,
    done: (err?: Error) => void,
  ): void {
    let completed = false;
    const doneOnce = (err?: Error) => {
      if (completed) return;
      completed = true;
      done(err);
    };
    try {
      // Do not return the promise to Fastify: both completion styles share
      // this guard, including hooks that call done and return a promise.
      const result = hook.call(this, request, reply, doneOnce);
      if (result && typeof result.then === 'function') {
        result.then(
          () => doneOnce(),
          err =>
            doneOnce(
              err || new fastify.errorCodes.FST_ERR_SEND_UNDEFINED_ERR(),
            ),
        );
      }
    } catch (err) {
      doneOnce(err);
    }
  }

  public setOnRequestHook(
    hook: (
      request: TRequest,
      reply: TReply,
      done: (err?: Error) => void,
    ) => void | Promise<void>,
  ) {
    this.onRequestHook = hook;
  }

  public setOnResponseHook(
    hook: (
      request: TRequest,
      reply: TReply,
      done: (err?: Error) => void,
    ) => void | Promise<void>,
  ) {
    this.onResponseHook = hook;
  }

  public async init() {
    if (this.multipartMode === 'eager') {
      this.useMultipart();
    }
    if (this.isMiddieRegistered) {
      return;
    }
    await this.registerMiddie();

    // Register any pending middlewares that were added before init
    if (this.pendingMiddlewares.length > 0) {
      for (const { args } of this.pendingMiddlewares) {
        (this.instance.use as any)(...args);
      }
      this.pendingMiddlewares = [];
    }
  }

  public listen(port: string | number, callback?: () => void): void;
  public listen(
    port: string | number,
    hostname: string,
    callback?: () => void,
  ): void;
  public listen(
    port: string | number,
    hostname: string,
    backlog: number,
    callback?: () => void,
  ): void;
  public listen(
    listenOptions: string | number | NestFastifyListenOptions,
    ...args: any[]
  ): void {
    const isFirstArgTypeofFunction = typeof args[0] === 'function';
    // The callback comes last, after the host and the backlog if any
    const lastArg = args[args.length - 1];
    const callback = isFunction(lastArg) ? lastArg : undefined;

    if (typeof listenOptions === 'string' && Number.isNaN(+listenOptions)) {
      // A string that is not a number is a Unix socket path or a named pipe.
      // The host does not apply to it.
      return this.instance.listen({ path: listenOptions }, callback);
    }

    let options: Record<string, any>;
    if (
      typeof listenOptions === 'object' &&
      (listenOptions.host !== undefined ||
        listenOptions.port !== undefined ||
        listenOptions.path !== undefined ||
        listenOptions.fd !== undefined)
    ) {
      // First parameter is an object with a path, port, fd and/or host attributes
      options = listenOptions;
    } else {
      options = {
        port: +listenOptions,
      };
    }
    if (!isFirstArgTypeofFunction) {
      options.host = args[0];
      if (typeof args[1] === 'number') {
        options.backlog = args[1];
      }
    }
    // Fastify listens on localhost when no host is given, but on every
    // interface for an empty one (e.g. a "HOST=" line in an env file)
    if (options.host === '') {
      options.host = undefined;
    }
    if (options.port !== undefined && !this.isValidPort(options.port)) {
      // Fastify calls `server.listen()` from its ready callback, where the
      // RangeError Node throws for a bad port becomes an unhandled rejection
      // and the callback never runs. Throw right away instead, as the
      // `http.Server` of the Express adapter does.
      const error = new RangeError(
        `Options.port should be >= 0 and < 65536. Received ${String(options.port)}.`,
      );
      throw Object.assign(error, { code: 'ERR_SOCKET_BAD_PORT' });
    }
    return this.instance.listen(options, callback);
  }

  private isValidPort(port: unknown): boolean {
    const value =
      typeof port === 'string' && port.trim() !== '' ? Number(port) : port;
    return (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= 65535
    );
  }

  public get(...args: any[]) {
    return this.injectRouteOptions('GET', ...args);
  }

  public post(...args: any[]) {
    return this.injectRouteOptions('POST', ...args);
  }

  public head(...args: any[]) {
    return this.injectRouteOptions('HEAD', ...args);
  }

  public delete(...args: any[]) {
    return this.injectRouteOptions('DELETE', ...args);
  }

  public put(...args: any[]) {
    return this.injectRouteOptions('PUT', ...args);
  }

  public patch(...args: any[]) {
    return this.injectRouteOptions('PATCH', ...args);
  }

  public options(...args: any[]) {
    return this.injectRouteOptions('OPTIONS', ...args);
  }

  public search(...args: any[]) {
    return this.injectRouteOptions('SEARCH', ...args);
  }

  public query(...args: any[]) {
    return this.injectRouteOptions('QUERY', ...args);
  }

  public propfind(...args: any[]) {
    return this.injectRouteOptions('PROPFIND', ...args);
  }

  public proppatch(...args: any[]) {
    return this.injectRouteOptions('PROPPATCH', ...args);
  }

  public mkcol(...args: any[]) {
    return this.injectRouteOptions('MKCOL', ...args);
  }

  public copy(...args: any[]) {
    return this.injectRouteOptions('COPY', ...args);
  }

  public move(...args: any[]) {
    return this.injectRouteOptions('MOVE', ...args);
  }

  public lock(...args: any[]) {
    return this.injectRouteOptions('LOCK', ...args);
  }

  public unlock(...args: any[]) {
    return this.injectRouteOptions('UNLOCK', ...args);
  }

  public all(...args: any[]) {
    // Fastify registers the route for the methods the instance supports at
    // this point. The ones it lacks by default are added first, rather than
    // with the first route for them (see `injectRouteOptions()`), so that the
    // route serves them as well, whether it is registered before or after.
    NON_DEFAULT_HTTP_METHODS.forEach(method => this.addHttpMethod(method));
    // Routes registered by Nest ("path, handler") get the route options
    // (e.g. the version), with the same methods as "fastify.all()".
    if (args.length === 2 && isFunction(args[1])) {
      return this.injectRouteOptions(this.instance.supportedMethods, ...args);
    }
    const handlerRef = args[args.length - 1];
    args[args.length - 1] = this.requireNonEmptyParams(args[0], handlerRef);
    return (this.instance.all as any)(...args);
  }

  public applyVersionFilter(
    handler: Function,
    version: VersionValue,
    versioningOptions: VersioningOptions,
  ): VersionedRoute<TRequest, TReply> {
    if (!this.versioningOptions) {
      this.versioningOptions = versioningOptions;
      // A Fastify instance the application passed in still has Fastify's own
      // `version` strategy (semver, read from `Accept-Version`), which no Nest
      // versioning type matches. Use Nest's, unless a route uses Fastify's.
      if (!this.instance.hasConstraintStrategy('version')) {
        this.instance.addConstraintStrategy(this.versionConstraint as any);
      }
    }
    const versionedRoute = handler as VersionedRoute<TRequest, TReply>;
    versionedRoute.version = version;
    return versionedRoute;
  }

  public reply(
    response: TRawResponse | TReply,
    body: any,
    statusCode?: number,
  ) {
    const fastifyReply: TReply = this.isNativeResponse(response)
      ? this.createReplyForRawResponse(response)
      : response;

    if (!isNil(statusCode)) {
      fastifyReply.status(statusCode);
    }
    // Fastify sends Buffers and the other views as they are, but a bare
    // ArrayBuffer is not a view: JSON.stringify would send `{}` and lose its
    // bytes. Send it as bytes, as the node adapter does.
    if (types.isAnyArrayBuffer(body)) {
      body = new Uint8Array(body);
      // Fastify sends a view as binary only when its buffer is an ArrayBuffer,
      // so a SharedArrayBuffer has to be copied into one.
      if (!(body.buffer instanceof ArrayBuffer)) {
        body = Buffer.from(body);
      }
    }
    // Over HTTP/1, Node sends a "Trailer" header only with a chunked body, and
    // throws when it commits the headers of any other response (e.g. an error
    // reply on a route that declares trailers, or a HEAD response). Of the
    // responses sent here, only a stream without a length is chunked. Fastify
    // sets the header of its own trailers (reply.trailer()) when it sends the
    // response.
    const removeTrailerHeader = () => {
      if (
        isFunction(fastifyReply.removeHeader) &&
        !(fastifyReply.raw instanceof http2.Http2ServerResponse) &&
        fastifyReply.getHeader('Trailer') !== undefined
      ) {
        fastifyReply.removeHeader('Trailer');
      }
    };
    // Fastify streams these as they are, as for a StreamableFile below
    const isStreamPayload =
      isObject(body) &&
      (isFunction((body as any).pipe) ||
        isFunction((body as any).getReader) ||
        Object.prototype.toString.call(body) === '[object Response]');
    if (!(body instanceof StreamableFile) && !isStreamPayload) {
      removeTrailerHeader();
    }
    // Fastify drops the body of a 204, but sends the one of a 205, which must
    // have none (RFC 9110). It gets no body or Content-Type and a zero
    // Content-Length instead, as in the Express and Node adapters. On a 304,
    // Node.js discards the body, but Fastify still reads the whole stream of
    // a StreamableFile before it ends the response, so it is destroyed too.
    if (
      fastifyReply.statusCode === HttpStatus.RESET_CONTENT ||
      (fastifyReply.statusCode === HttpStatus.NOT_MODIFIED &&
        body instanceof StreamableFile)
    ) {
      if (body instanceof StreamableFile) {
        const stream = body.getStream();
        if (isFunction(stream?.destroy)) {
          stream.destroy();
        }
      }
      fastifyReply.removeHeader('Content-Type');
      fastifyReply.removeHeader('Transfer-Encoding');
      removeTrailerHeader();
      return fastifyReply.send();
    }
    if (body instanceof StreamableFile) {
      const file = body;
      const stream = file.getStream();
      // Once the reply was sent (e.g. by `handlerTimeout`), send() drops the
      // stream without consuming or destroying it.
      if (fastifyReply.sent && isFunction(stream?.destroy)) {
        stream.destroy();
      }
      const streamHeaders = file.getHeaders();
      if (
        fastifyReply.getHeader('Content-Type') === undefined &&
        streamHeaders.type !== undefined
      ) {
        fastifyReply.header('Content-Type', streamHeaders.type);
      }
      if (
        fastifyReply.getHeader('Content-Disposition') === undefined &&
        streamHeaders.disposition !== undefined
      ) {
        fastifyReply.header('Content-Disposition', streamHeaders.disposition);
      }
      // A "Transfer-Encoding" forbids a "Content-Length" (RFC 9112)
      if (
        fastifyReply.getHeader('Content-Length') === undefined &&
        fastifyReply.getHeader('Transfer-Encoding') === undefined &&
        streamHeaders.length !== undefined
      ) {
        fastifyReply.header('Content-Length', streamHeaders.length);
      }
      if (
        fastifyReply.raw?.req?.method === 'HEAD' ||
        fastifyReply.getHeader('Content-Length') !== undefined ||
        // HTTP/1.0 without "TE: chunked" (HTTP/2 has no such property)
        (fastifyReply.raw as http.ServerResponse | undefined)
          ?.useChunkedEncodingByDefault === false
      ) {
        removeTrailerHeader();
      }
      body = stream;
      // Fastify's HEAD route handler resumes a stream payload, and a route
      // declared for HEAD (or a raw response) pipes it into a response that
      // discards it, so the whole source would be read for nothing. Fastify
      // gets an empty stream instead, as an empty body would reset
      // Content-Length to 0.
      if (
        fastifyReply.raw?.req?.method === 'HEAD' &&
        isFunction(stream?.destroy)
      ) {
        stream.destroy();
        body = Readable.from([]);
      } else {
        if (fastifyReply.raw && isFunction(stream?.destroy)) {
          // Fastify destroys the stream once the response has closed. The
          // response of a pipelined request that waits behind others on the
          // connection may never close, even when the connection does.
          onResponseClose(fastifyReply.raw, () => {
            if (!stream.readableEnded) {
              stream.destroy();
            }
          });
        }
        if (stream?.readableObjectMode) {
          body = this.toWritableChunks(stream, file);
        }
      }
    }
    // Fastify passes an Error payload to the error handler instead of
    // sending it. An Error body sent with an error status, as for
    // `new UnauthorizedException(err)`, gets the standard body of the status
    // instead, without the properties of the Error.
    if (
      body instanceof Error &&
      fastifyReply.statusCode >= HttpStatus.BAD_REQUEST
    ) {
      body = {
        statusCode: fastifyReply.statusCode,
        message: STATUS_CODES[fastifyReply.statusCode] ?? 'Error',
      };
    }
    const responseContentType = fastifyReply.getHeader('Content-Type');
    if (
      typeof responseContentType === 'string' &&
      !isJsonContentType(responseContentType) &&
      isErrorBody(body, statusCode, fastifyReply)
    ) {
      Logger.warn(
        "Content-Type doesn't match Reply body, you might need a custom ExceptionFilter for non-JSON responses",
        FastifyAdapter.name,
      );
      fastifyReply.header('Content-Type', 'application/json');
    }
    // Fastify sends a string with an explicit Content-Type as the app set it,
    // while Express and the node adapter add the charset of a textual type.
    // Keep the adapters consistent so a text body is not decoded as latin1.
    const contentType = fastifyReply.getHeader('Content-Type');
    if (
      typeof body === 'string' &&
      typeof contentType === 'string' &&
      contentType.includes('/') &&
      !/;\s*charset\s*=/i.test(contentType)
    ) {
      const normalized = lookupContentType(contentType);
      if (normalized && normalized !== contentType) {
        fastifyReply.header('Content-Type', normalized);
      }
    }
    return fastifyReply.send(body);
  }

  public status(response: TRawResponse | TReply, statusCode: number) {
    if (this.isNativeResponse(response)) {
      response.statusCode = statusCode;
      return response;
    }
    return (response as { code: Function }).code(statusCode);
  }

  public end(response: TRawResponse | TReply, message?: string) {
    if (this.isNativeResponse(response)) {
      response.end(message!);
      return;
    }
    const reply: TReply = response;
    reply.raw.end(message!);
  }

  public render(
    response: TRawResponse | (TReply & { view: Function }),
    view: string,
    options: any,
  ) {
    if (!response) {
      return response;
    }
    if (!this.isNativeResponse(response)) {
      const reply = response as TReply & { view: Function };
      return reply.view(view, options);
    }
    // The reply created for a raw response is a plain Fastify reply, without
    // the "view" decorator @fastify/view adds to the replies of the instance,
    // so that decorator is called on it: rendering, the Content-Type and
    // sending the page or the error stay those of the plugin
    const instance = this.instance as TInstance & Record<symbol, any>;
    const fastifyReply = this.createReplyForRawResponse(response);
    // Its renderers read the route options of the request, and a raw
    // response has no route
    (fastifyReply.request as { routeOptions?: object }).routeOptions = {};
    return instance[kReply].prototype.view.call(fastifyReply, view, options);
  }

  public redirect(
    response: TRawResponse | TReply,
    statusCode: number,
    url: string,
  ) {
    const fastifyReply: TReply = this.isNativeResponse(response)
      ? this.createReplyForRawResponse(response)
      : response;
    const code = statusCode ?? HttpStatus.FOUND;
    return fastifyReply.status(code).redirect(url);
  }

  public setErrorHandler(handler: Parameters<TInstance['setErrorHandler']>[0]) {
    return this.instance.setErrorHandler(handler);
  }

  public setNotFoundHandler(handler: Function) {
    return this.instance.setNotFoundHandler(handler as any);
  }

  public getHttpServer<T = TServer>(): T {
    return this.instance.server as unknown as T;
  }

  public getInstance<T = TInstance>(): T {
    return this.instance as unknown as T;
  }

  public register<
    TRegister extends Parameters<
      FastifyRegister<FastifyInstance<TServer, TRawRequest, TRawResponse>>
    >,
  >(plugin: TRegister['0'], opts?: TRegister['1']) {
    if (
      this.multipartMode !== 'off' &&
      isFastifyMultipartPlugin(plugin) &&
      !this.instance.hasRequestDecorator('isMultipart')
    ) {
      // The adapter owns the "@fastify/multipart" registration, so that the
      // plugin is registered once whether or not the user registers it too.
      // The user's options apply over the adapter's.
      this.multipartOptions = { ...this.multipartOptions, ...opts };
      this.useMultipart();
      return this.instance;
    }
    return (this.instance.register as any)(plugin, opts);
  }

  /**
   * Registers the "@fastify/multipart" plugin, unless the adapter's
   * `multipart` option is `false`, or the plugin has been registered
   * already by the time it loads. Idempotent. Called by the upload
   * interceptors from "@nestjs/platform-fastify/multipart".
   *
   * The plugin is loaded lazily, and a missing package fails the
   * application's startup (`ready()`) with an error naming the package,
   * rather than exiting the process.
   */
  public useMultipart() {
    if (this.multipartMode === 'off' || this.isMultipartRequested) {
      return;
    }
    this.isMultipartRequested = true;
    const registerMultipart = async (instance: FastifyInstance) => {
      // Plugins load in registration order, so one the user registered
      // before this point has loaded by now.
      if (instance.hasRequestDecorator('isMultipart')) {
        return;
      }
      const multipart = await tryLoadPackage(
        '@fastify/multipart',
        () => import('@fastify/multipart'),
      );
      if (!multipart) {
        throw new Error(MISSING_MULTIPART_PACKAGE_MESSAGE);
      }
      // Copied: the plugin writes its defaults into the options it receives.
      const { limits, ...options } = this.multipartOptions;
      await instance.register(multipart, {
        ...options,
        ...(limits && { limits: { ...limits } }),
      });
    };
    // Like `fastify-plugin`: register on the root context, not a child one.
    Object.assign(registerMultipart, {
      [Symbol.for('skip-override')]: true,
      [Symbol.for('fastify.display-name')]: 'nestjs-multipart',
    });
    this.instance.register(registerMultipart as any);
  }

  public inject(): LightMyRequestChain;
  public inject(opts: InjectOptions | string): Promise<LightMyRequestResponse>;
  public inject(
    opts?: InjectOptions | string,
  ): LightMyRequestChain | Promise<LightMyRequestResponse> {
    return this.instance.inject(opts!);
  }

  public beforeClose() {
    this.isShuttingDown = true;
  }

  public async close() {
    this.isShuttingDown = true;
    this.isClosing = true;
    try {
      this.closeOpenConnections();
    } finally {
      await this.instance.close().catch(err => {
        // Check if server is still running
        if (err.code !== 'ERR_SERVER_NOT_RUNNING') {
          throw err;
        }
      });
    }
  }

  public initHttpServer(options: NestApplicationOptions = {}) {
    this.httpServer = this.instance.server;
    this.return503OnClosing = !!options?.return503OnClosing;
    if (options?.forceCloseConnections) {
      this.trackOpenConnections();
    }
  }

  // `register()` accepts a promise of a plugin, so the import is handed over
  // unawaited on purpose. `NestApplication.useStaticAssets()` discards what
  // this returns, so awaiting here would enqueue the plugin after the caller
  // has already moved on to `listen()`.
  public useStaticAssets(options: FastifyStaticOptions) {
    if (isFunction(options?.setHeaders)) {
      options = { ...options, setHeaders: this.guardSetHeaders(options) };
    }
    return this.register(
      loadPackage(
        '@fastify/static',
        'FastifyAdapter.useStaticAssets()',
        () => import('@fastify/static'),
      ),
      options,
    );
  }

  private guardSetHeaders(options: FastifyStaticOptions) {
    const { setHeaders } = options;
    const logger = this.logger;
    // @fastify/static calls it while sending a file, where nothing catches
    // what it throws: the response is destroyed instead, as send does. A
    // rejection of an async one is logged, as it is on the other adapters.
    return function (this: unknown, reply: any, path: string, stat: any) {
      try {
        const result: unknown = setHeaders!.call(this, reply, path, stat);
        // `(reply) => reply.header(...)` returns the reply, a thenable whose
        // `then()` throws without a fulfillment callback.
        if (
          result &&
          result !== reply &&
          typeof (result as Promise<void>).then === 'function'
        ) {
          (result as Promise<void>).then(undefined, (err: unknown) =>
            logger.error(err),
          );
        }
      } catch (err) {
        logger.error(err);
        reply.raw.destroy();
      }
    };
  }

  // Handed over unawaited for the same reason as `useStaticAssets()` above.
  public setViewEngine(options: FastifyViewOptions | string) {
    if (isString(options)) {
      new Logger('FastifyAdapter').error(
        "setViewEngine() doesn't support a string argument.",
      );
      Logger.flush();
      process.exit(1);
    }
    return this.register(
      loadPackage(
        '@fastify/view',
        'FastifyAdapter.setViewEngine()',
        () => import('@fastify/view'),
      ),
      options,
    );
  }

  public isHeadersSent(response: TRawResponse | TReply): boolean {
    if (this.isNativeResponse(response)) {
      return response.headersSent;
    }
    const reply: TReply = response;
    // `reply.sent` only covers hijacked or ended replies, not headers
    // already flushed through `reply.raw`.
    return reply.sent || reply.raw.headersSent;
  }

  public getHeader(response: TRawResponse | TReply, name: string) {
    return response.getHeader(name);
  }

  public setHeader(
    response: TRawResponse | TReply,
    name: string,
    value: string,
  ) {
    if (this.isNativeResponse(response)) {
      return response.setHeader(name, value);
    }
    const reply: TReply = response;
    return reply.header(name, value);
  }

  public appendHeader(
    response: TRawResponse | TReply,
    name: string,
    value: string,
  ) {
    if (this.isNativeResponse(response)) {
      const current = response.getHeader(name);
      return response.setHeader(
        name,
        current === undefined ? value : [current, value].flat().map(String),
      );
    }
    const reply: TReply = response;
    // A set-cookie value can live on the reply or only on the raw response
    // (e.g., set by a middleware). Reply.getHeader() reads both, and the
    // merged list is written to both: reply.send() sends the reply headers,
    // while a hijacked reply or a handler that ends reply.raw sends the raw
    // ones.
    if (String(name).toLowerCase() === 'set-cookie') {
      const current = reply.getHeader(name);
      const values =
        current === undefined ? [value] : [current, value].flat().map(String);
      reply.removeHeader(name);
      reply.header(name, values);
      if (!reply.raw.headersSent) {
        // A copy, so a later reply.header() call does not change the raw header
        reply.raw.setHeader(name, [...values]);
      }
      return reply;
    }
    const current = reply.getHeader(name);
    if (current === undefined) {
      return reply.header(name, value);
    }
    const values = Array.isArray(current) ? current : [current];
    return reply.header(name, values.concat(value));
  }

  public getRequestHostname(request: TRequest): string {
    return request.hostname;
  }

  public getRequestMethod(request: TRequest): string {
    return request.raw ? request.raw.method! : request.method;
  }

  public getRequestUrl(request: TRequest): string;
  public getRequestUrl(request: TRawRequest): string;
  public getRequestUrl(request: TRequest & TRawRequest): string {
    return this.getRequestOriginalUrl(request.raw || request);
  }

  public enableCors(
    options?: FastifyCorsOptions | FastifyCorsOptionsDelegateCallback,
  ) {
    // `@fastify/cors` always uses the default `onRequest` hook when `opts` is a function
    const hook = isFunction(options) ? undefined : options?.hook;
    if (hook && hook !== 'onRequest') {
      // A later hook runs after Nest middleware wherever it is added
      this.register(
        import('@fastify/cors') as unknown as Parameters<
          TInstance['register']
        >[0],
        this.observeCorsDelegator(options),
      );
      return;
    }
    const registerCors = async (instance: TInstance) => {
      const { default: fastifyCors } = await import('@fastify/cors');
      // `@fastify/cors` adds its request hook to the instance it is given,
      // which would run after middie: the hook is kept so that the hook added
      // in the constructor runs it instead
      const corsInstance = new Proxy(instance, {
        get: (target, prop) => {
          if (prop === 'addHook') {
            return (
              name: string,
              hookFn: NonNullable<typeof this.corsHook>,
            ) => {
              if (name === 'onRequest' && !this.corsHook) {
                this.corsHook = hookFn;
                return corsInstance;
              }
              return (target.addHook as Function).call(target, name, hookFn);
            };
          }
          const value = Reflect.get(target, prop, target);
          return isFunction(value) ? value.bind(target) : value;
        },
      });
      // As `register()` would, call a function that takes the instance for
      // the options; one that takes `(request, callback)` is the options
      // delegate of `@fastify/cors` (and the `cors` option). A 1-argument
      // async function compiles against the callback type, so reject a
      // thenable here instead of letting `@fastify/cors` spread it and fall
      // back to `origin: '*'`.
      const resolvedOptions =
        isFunction(options) && (options as Function).length < 2
          ? (options as Function)(instance)
          : options;
      if (
        resolvedOptions &&
        typeof (resolvedOptions as PromiseLike<unknown>).then === 'function'
      ) {
        (resolvedOptions as PromiseLike<unknown>).then(undefined, () => {});
        throw new TypeError(
          'enableCors(): a promise delegator must be passed as { delegator: async req => options }',
        );
      }
      const corsOptions = this.observeCorsDelegator(resolvedOptions);
      await new Promise<void>((resolve, reject) =>
        (
          fastifyCors as unknown as FastifyPluginCallback<
            FastifyCorsOptions | FastifyCorsOptionsDelegateCallback
          >
        )(corsInstance as unknown as FastifyInstance, corsOptions ?? {}, err =>
          err ? reject(err) : resolve(),
        ),
      );
    };
    // Like `fastify-plugin`: register on the root context, not a child one.
    Object.assign(registerCors, {
      [Symbol.for('skip-override')]: true,
      [Symbol.for('fastify.display-name')]: 'nestjs-cors',
    });
    this.instance.register(registerCors as any);
  }

  // `@fastify/cors` drops the promise an async callback delegator returns,
  // so a rejection before it calls back (e.g. a tenant lookup that fails)
  // would hang the request and escape as an unhandled rejection. Forward it
  // to the callback instead, as the Express adapter does; a rejection after
  // the callback can only be logged. Only callback delegators are wrapped:
  // the plugin tells them from promise delegators by arity, and it already
  // forwards a promise delegator's resolved options and rejection itself.
  private observeCorsDelegator(
    options?: FastifyCorsOptions | FastifyCorsOptionsDelegateCallback,
  ) {
    const logger = this.logger;
    const observe = (delegator: Function) =>
      function (this: unknown, req: unknown, callback: Function) {
        let completed = false;
        const callbackOnce = (err: Error | null, value?: unknown) => {
          if (completed) {
            if (err) {
              logger.error(err);
            }
            return;
          }
          completed = true;
          callback(err, value);
        };
        const result = delegator.call(this, req, callbackOnce);
        if (result && typeof result.then === 'function') {
          result.then(undefined, (err: unknown) =>
            callbackOnce(
              err instanceof Error ? err : new Error('CORS delegator failed'),
            ),
          );
        }
      };
    if (isFunction(options)) {
      return (options as Function).length >= 2
        ? (observe(options as Function) as FastifyCorsOptionsDelegateCallback)
        : options;
    }
    if (
      options &&
      isFunction(options.delegator) &&
      (options.delegator as Function).length >= 2
    ) {
      return { ...options, delegator: observe(options.delegator) };
    }
    return options;
  }

  /**
   * Copies the headers `@fastify/cors` set on the reply to the Node.js
   * response, so that a response a middleware ends itself, or the error
   * response of a middleware that throws (sent through a new reply), carries
   * them too. Fastify merges them into the response it sends, in which the
   * reply's own values win.
   */
  private copyCorsHeadersToRaw(reply: TReply) {
    if (reply.raw.headersSent) {
      return;
    }
    const headers = reply.getHeaders();
    for (const name of Object.keys(headers)) {
      const value = headers[name];
      if (
        !isUndefined(value) &&
        (name === 'vary' || name.startsWith('access-control-'))
      ) {
        reply.raw.setHeader(name, value);
      }
    }
  }

  /**
   * Runs the request hook of the built-in HTTP security features in an
   * `onRequest` hook added by the constructor: before middie (Nest middleware
   * and `app.use()` middleware, whenever they are registered), content-type
   * parsing, guards and handlers, and also for unmatched routes. Headers set
   * by the hook go to the Node.js response (`reply.raw`): Fastify merges them
   * into every response it sends, errors and `404`s included, while
   * `reply.header()` / `@Header()` values take precedence, and responses
   * written to `reply.raw` directly (e.g. `@Sse()`, or middleware) carry them
   * too. A rejection goes to `done(error)`, i.e. to the Nest exception layer
   * installed with `setErrorHandler()`.
   */
  public registerSecurityHook(hook: SecurityRequestHook<TRequest>) {
    this.securityHook = hook;
  }

  public registerParserMiddleware(prefix?: string, rawBody?: boolean) {
    if (this._isParserRegistered) {
      return;
    }

    this.registerUrlencodedContentParser(rawBody);
    this.registerJsonContentParser(rawBody);

    this._isParserRegistered = true;
    this._pathPrefix = prefix
      ? !prefix.startsWith('/')
        ? `/${prefix}`
        : prefix
      : undefined;
  }

  public useBodyParser(
    type: string | string[] | RegExp,
    rawBody: boolean,
    options?: NestFastifyBodyParserOptions,
    parser?: FastifyBodyParser<Buffer, TServer>,
  ) {
    if (Array.isArray(type)) {
      // One by one, so that each content type gets its own default parser.
      for (const contentType of type) {
        this.useBodyParser(contentType, rawBody, options, parser);
      }
      return;
    }
    const parserOptions = {
      ...(options || {}),
      parseAs: 'buffer' as const,
    };
    const bodyParser = parser ?? this.getDefaultBodyParser(type);

    this.getInstance().addContentTypeParser<Buffer>(
      type,
      parserOptions,
      (
        req: RawBodyRequest<FastifyRequest<any, TServer, TRawRequest>>,
        body: Buffer,
        done,
      ) => {
        if (rawBody === true && Buffer.isBuffer(body)) {
          req.rawBody = body;
        }

        if (bodyParser) {
          this.runBodyParser(bodyParser, req, body, done);
          return;
        }

        done(null, body);
      },
    );

    this.registeredContentTypes.add(this.normalizeContentType(type));
  }

  /**
   * Runs a parser given to `useBodyParser()`, like `runLifecycleHook()` runs
   * a hook: it completes once, a synchronous throw is passed to `done`, and so
   * is the rejection of the promise the parser returns, which Fastify would
   * not see (the content type parser above returns nothing). A parser that
   * declares `done` completes through it; the value any other one resolves
   * with is the parsed body. The promise is not returned to Fastify, which
   * would call `done` a second time for an async parser that calls it.
   */
  private runBodyParser(
    parser: FastifyBodyParser<Buffer, TServer>,
    req: FastifyRequest<any, TServer, TRawRequest>,
    body: Buffer,
    done: (err: Error | null, body?: unknown) => void,
  ): void {
    let completed = false;
    const doneOnce = (err: Error | null, parsed?: unknown) => {
      if (completed) return;
      completed = true;
      done(err, parsed);
    };
    const fail = (err: Error) => {
      if (completed) {
        this.logger.error(err);
        return;
      }
      doneOnce(err || new fastify.errorCodes.FST_ERR_SEND_UNDEFINED_ERR());
    };
    try {
      const result: any = parser(req as any, body, doneOnce);
      if (result && typeof result.then === 'function') {
        result.then((parsed: unknown) => {
          if (parser.length < 3) {
            doneOnce(null, parsed);
          }
        }, fail);
      }
    } catch (err) {
      fail(err);
    }
  }

  public async createMiddlewareFactory(
    requestMethod: RequestMethod,
  ): Promise<(path: string, callback: Function) => any> {
    if (!this.isMiddieRegistered) {
      await this.registerMiddie();
    }
    const mount = (path: string, callback: Function) => {
      const hasEndOfStringCharacter = path.endsWith('$');
      path = hasEndOfStringCharacter ? path.slice(0, -1) : path;

      let normalizedPath = LegacyRouteConverter.tryConvert(path);

      // Fallback to "*path" to support plugins like GraphQL
      normalizedPath = normalizedPath === '/*path' ? '*path' : normalizedPath;

      try {
        const { matches, matchesWithEmptyParams, isMatchedByMiddie } =
          this.createPathMatcher(normalizedPath, hasEndOfStringCharacter);

        // The middleware is added to the root and to the contexts created
        // since middie was registered (see below), and @fastify/middie
        // >= 9.3.9 also adds the one of the root to those contexts, so two
        // copies may see the same request. Only the first one runs it.
        const handledRequests = new WeakSet<object>();
        const createMiddleware =
          (stripsPath: boolean) =>
          (req: any, res: any, next: (err?: Error) => void) => {
            if (handledRequests.has(req)) {
              return next();
            }
            const queryParamsIndex = req.originalUrl.indexOf('?');
            let pathname =
              queryParamsIndex >= 0
                ? req.originalUrl.slice(0, queryParamsIndex)
                : req.originalUrl;

            pathname = this.sanitizeUrl(pathname);

            if (normalizedPath) {
              if (
                !matches(pathname) &&
                !(
                  matchesWithEmptyParams &&
                  this.emptyParamRequests.has(req) &&
                  matchesWithEmptyParams(pathname)
                )
              ) {
                return next();
              }
              if (stripsPath) {
                // Strips the path from "req.url", as @fastify/middie does
                // when it matches the path itself
                const suffixIndex = req.originalUrl.search(/[?#]/);
                req.url =
                  suffixIndex >= 0
                    ? `/${req.originalUrl.slice(suffixIndex)}`
                    : '/';
              }
            }
            handledRequests.add(req);
            this.runMiddleware(callback, req, res, next);
          };

        // The following type assertion is valid as we use import('@fastify/middie') rather than require('@fastify/middie')
        // ref https://github.com/fastify/middie/pull/55
        this.instance.use(
          isMatchedByMiddie ? normalizedPath : '/',
          createMiddleware(!isMatchedByMiddie),
        );
        // The RegExp of @fastify/middie does not match an empty parameter
        // either, so the requests matched that way get the middleware from a
        // copy that matches the path itself.
        if (isMatchedByMiddie && matchesWithEmptyParams) {
          const middleware = createMiddleware(true);
          this.instance.use(
            '/',
            (req: any, res: any, next: (err?: Error) => void) =>
              this.emptyParamRequests.has(req)
                ? middleware(req, res, next)
                : next(),
          );
        }
        // The contexts created since middie was registered have a copy of the
        // middleware of their parent without this one (see `registerMiddie()`).
        // It is registered there without its path, which middie would prefix
        // with the one of the context.
        for (const context of this.middieContexts) {
          // With `skipMiddie`, a context may be older than middie. It then
          // has no "use()" of its own and shares the middleware of the root,
          // which must not get this one a second time.
          if (Object.hasOwn(context, 'use')) {
            context.use(createMiddleware(true));
          }
        }
      } catch (e) {
        if (e instanceof TypeError) {
          LegacyRouteConverter.printError(path);
        }
        throw e;
      }
    };
    return (path: string, callback: Function) => {
      // forRoutes('/') also runs on the prefixed routes when "/" is excluded
      // from the global prefix (#13401). Not { path: '/', method }, which is
      // also what the root route of a controller comes in as. The prefix is
      // only known once the body parser is registered
      const prefix = this._pathPrefix && stripEndSlash(this._pathPrefix);
      if (
        prefix &&
        (requestMethod as number) === -1 &&
        (path === '/' || path === '')
      ) {
        mount(`${prefix}/{*path}`, callback);
      }
      return mount(path, callback);
    };
  }

  /**
   * Matches the paths of a middleware (path-to-regexp syntax) with a request
   * path as `sanitizeUrl()` returns it, the way the router matches the route
   * of the same path. `isMatchedByMiddie` tells whether the RegExp of
   * @fastify/middie, which sees the request path in another form, matches the
   * same paths; the path must be matched with `matches()` otherwise.
   */
  private createPathMatcher(path: string, endsAtPath = false) {
    // A case-insensitive router lower-cases the decoded path, where some
    // characters only fold to ASCII ("%E2%84%AA", KELVIN SIGN, is routed as
    // "k"). The RegExp of @fastify/middie does not fold them.
    const { caseSensitive } = this.getRouteMatchingOptions();

    // Such a router lower-cases the paths of its routes too, with
    // "toLowerCase()", which the "i" flag of a RegExp does not follow for
    // every letter ("\u0130" lower-cases to "i\u0307"), so the path of the
    // middleware is lower-cased like the request path (see `sanitizeUrl()`)
    let { regexp: re } = pathToRegexp(
      caseSensitive ? path : path.toLowerCase(),
    );
    re = endsAtPath ? new RegExp(re.source + '$', re.flags) : re;
    // The RegExp keeps the text that follows a parameter in a segment out of
    // the next parameter ("/:id-for-:customer"). Its "i" flag keeps out the
    // other cases of that text too, which a case-sensitive router does not
    // ("/17-for-x-FOR-" is "x-FOR-" for "customer"), so the path is also
    // matched case-sensitively. Such a path is not matched by @fastify/middie,
    // whose RegExp has the "i" flag as well.
    const sensitiveRe =
      caseSensitive && hasCaseFoldedExclusion(re.source)
        ? new RegExp(re.source, re.flags.replace('i', ''))
        : undefined;

    // The router matches some text in a decoded form of the request path
    // (see `hasTextDecodedByRouter()`): such a path is also matched with the
    // reserved characters but "/" decoded, then with "%25" folded as well.
    // Where that decodes more than the router does, the middleware only runs
    // for more requests.
    const { tokens } = parse(caseSensitive ? path : path.toLowerCase());
    const hasDecodedText = hasTextDecodedByRouter(parse(path).tokens);
    const createMatcher = (regexp: RegExp, alternative?: RegExp) => {
      const matchesForm = (pathname: string) => {
        const form = pathname.endsWith('/') ? pathname : `${pathname}/`;
        return regexp.test(form) || !!alternative?.test(form);
      };
      return (pathname: string) => {
        if (matchesForm(pathname)) {
          return true;
        }
        if (!hasDecodedText) {
          return false;
        }
        const decoded = pathname.replace(RESERVED_ESCAPES, decodeURIComponent);
        return (
          matchesForm(decoded) || matchesForm(decoded.replaceAll('%25', '%'))
        );
      };
    };
    // The router matches an empty path segment for a route parameter, which
    // path-to-regexp does not. For the requests it matched that way (see
    // `hasUnguardedEmptyRouteParam()`), the path is matched with the
    // parameters allowed to be empty, so that the middleware of a path runs
    // for every request the route of that path answers.
    const matchesWithEmptyParams = hasParam(tokens)
      ? createMatcher(
          new RegExp(`^(?:${toEmptyParamsSource(tokens)})\\/?$`, re.flags),
        )
      : undefined;
    return {
      matches: createMatcher(re, sensitiveRe),
      matchesWithEmptyParams,
      // @fastify/middie (>= 9.3.6) adds a "/" in front of a path that does
      // not start with one, which a path starting with an optional group
      // ("{/:locale}/account") does not need
      isMatchedByMiddie:
        caseSensitive &&
        !hasDecodedText &&
        !sensitiveRe &&
        !path.startsWith('{'),
    };
  }

  private runMiddleware(
    middleware: Function,
    req: unknown,
    res: unknown,
    next: (err?: Error) => void,
  ): void {
    let completed = false;
    const nextOnce = (err?: Error) => {
      if (completed) return;
      completed = true;
      next(err);
    };
    try {
      // middie discards the return value, so the promise is observed here:
      // the proxies of `RouterProxy` reject when the exception layer throws,
      // and an async middleware passed to `use()` when it throws.
      // Its resolution is not passed to `next`, as a middleware that answers
      // the request does not call it.
      const result = middleware(req, res, nextOnce);
      if (result && typeof result.then === 'function') {
        result.then(undefined, (err: Error) => {
          if (completed) {
            this.logger.error(err);
            return;
          }
          nextOnce(err || new fastify.errorCodes.FST_ERR_SEND_UNDEFINED_ERR());
        });
      }
    } catch (err) {
      nextOnce(err);
    }
  }

  public getType(): string {
    return 'fastify';
  }

  public isRouteOrderSensitive(): boolean {
    return false;
  }

  public hasRouteConstraints(handler: Function): boolean {
    return !isUndefined(
      Reflect.getMetadata(FASTIFY_ROUTE_CONSTRAINTS_METADATA, handler),
    );
  }

  // The return type is spelled out (rather than "RouteMatchingOptions") so
  // that the declarations still compile against an older "@nestjs/common"
  public getRouteMatchingOptions(): {
    caseSensitive: boolean;
    ignoreTrailingSlash: boolean;
    removesTrailingSlash: boolean;
    maxParamLength: number;
    useSemicolonDelimiter: boolean;
    caseSensitiveParamSuffix: boolean;
  } {
    const initialConfig = this.instance.initialConfig as FastifyServerOptions;
    // Absent when a Fastify instance created without it is passed in
    const routerOptions = (initialConfig.routerOptions ??
      {}) as Partial<FastifyServerOptions>;
    return {
      caseSensitive: !(
        routerOptions.caseSensitive === false ||
        initialConfig.caseSensitive === false
      ),
      ignoreTrailingSlash: !!(
        routerOptions.ignoreTrailingSlash || initialConfig.ignoreTrailingSlash
      ),
      // find-my-way trims the slash before it looks for a route
      removesTrailingSlash: true,
      maxParamLength: this.getMaxParamLength(initialConfig),
      // Read as "sanitizeUrl()" reads it
      useSemicolonDelimiter: !!(
        routerOptions.useSemicolonDelimiter ||
        initialConfig.useSemicolonDelimiter
      ),
      // find-my-way lower-cases the static parts of a path only, and matches
      // a parameter with the text after it in its segment as written
      caseSensitiveParamSuffix: true,
    };
  }

  /**
   * Returns the "maxParamLength" the router uses. The one of "routerOptions"
   * wins, but "initialConfig" fills it in with the default (100) when only
   * the top-level option is set, so the lower one is taken then. A value of
   * 0 means the default, as for find-my-way.
   */
  private getMaxParamLength(initialConfig: FastifyServerOptions): number {
    const defaultMaxParamLength = 100;
    const topLevel = initialConfig.maxParamLength || defaultMaxParamLength;
    const routerOptions = initialConfig.routerOptions as
      Partial<FastifyServerOptions> | undefined;
    if (!routerOptions) {
      return topLevel;
    }
    const fromRouterOptions =
      routerOptions.maxParamLength || defaultMaxParamLength;
    return fromRouterOptions === defaultMaxParamLength
      ? Math.min(fromRouterOptions, topLevel)
      : fromRouterOptions;
  }

  public use(...args: any[]) {
    // middie neither observes the promise a middleware returns nor catches
    // what it throws once an earlier one called "next" asynchronously, so
    // each middleware is run like those of `createMiddlewareFactory()`
    args = args.map(arg => this.wrapMiddleware(arg));
    // Fastify requires @fastify/middie plugin to be registered before middleware can be used.
    // If middie is not registered yet, we queue the middleware and register it later during init.
    if (!this.isMiddieRegistered) {
      this.pendingMiddlewares.push({ args });
      return this;
    }
    return (this.instance.use as any)(...args);
  }

  private wrapMiddleware(arg: unknown): unknown {
    if (Array.isArray(arg)) {
      return arg.map(item => this.wrapMiddleware(item));
    }
    // A path is left as it is, and so is a function with more than three
    // parameters: with `skipMiddie`, "use()" belongs to the plugin the
    // application registered, which may tell error handlers by their arity
    if (!isFunction(arg) || arg.length > 3) {
      return arg;
    }
    const middleware = arg;
    return (req: unknown, res: unknown, next: (err?: Error) => void) =>
      this.runMiddleware(middleware, req, res, next);
  }

  public mapException(error: unknown): unknown {
    // A 5xx FastifyError (e.g. FST_ERR_HANDLER_TIMEOUT) is a server fault: it
    // stays unmapped, so the built-in filter logs it, like an http-errors one.
    if (
      (this.isHttpFastifyError(error) || isRequestAbortedError(error)) &&
      error.statusCode < 500
    ) {
      return new HttpException(error.message, error.statusCode, {
        cause: error,
      });
    }
    // http-errors (used by Express middleware such as body-parser) carry a
    // numeric statusCode and an expose flag. Without this case, errors like
    // PayloadTooLargeError reach custom exception filters as a raw http-errors
    // instance rather than an HttpException, as on Express (#18213). A 5xx one
    // is a server fault: it stays unmapped, so the built-in filter still logs it.
    if (isHttpError(error) && error.statusCode < 500) {
      return new HttpException(
        // An error that must not reach the client only gets a status text,
        // like the built-in exception filter answers it
        error.expose === false
          ? (STATUS_CODES[error.statusCode] ?? 'Internal server error')
          : error.message,
        error.statusCode,
        { cause: error },
      );
    }

    return error;
  }

  private isHttpFastifyError(
    error: any,
  ): error is Error & { statusCode: number } {
    // condition based on this code - https://github.com/fastify/fastify-error/blob/d669b150a82968322f9f7be992b2f6b463272de3/index.js#L22
    return (
      error.statusCode !== undefined &&
      error instanceof Error &&
      error.name === 'FastifyError'
    );
  }

  protected registerWithPrefix(
    factory:
      | FastifyPluginCallback<any>
      | FastifyPluginAsync<any>
      | Promise<{ default: FastifyPluginCallback<any> }>
      | Promise<{ default: FastifyPluginAsync<any> }>,
    prefix = '/',
  ) {
    return this.instance.register(factory, { prefix });
  }

  /**
   * Fastify pipes a stream into the response, whose write() throws for a chunk
   * that is neither a string nor bytes, inside the "data" listener of pipe(),
   * where nothing catches it. A source in object mode (e.g. "Readable.from()"
   * over values) is checked as it is read instead, by a stream that Fastify
   * sends in its place, and that fails on such a chunk before writing it.
   */
  private toWritableChunks(stream: Readable, file: StreamableFile): Readable {
    const logger = this.logger;
    // Passes the chunks on as they are (an empty string, too, which sends
    // the headers early), one at a time, so that it does not read ahead of
    // the response
    const checked = new Transform({
      objectMode: true,
      highWaterMark: 1,
      transform(chunk, _encoding, callback) {
        if (isWritableChunk(chunk)) {
          return callback(null, chunk);
        }
        // Answered like a failing file stream on the other adapters: a 400
        // with the standard body before any data (see `mapException()`),
        // and an aborted response after
        const err = Object.assign(
          new TypeError(
            `A StreamableFile can only send string and Uint8Array chunks, received ${typeof chunk}`,
          ),
          { status: 400, statusCode: 400, expose: false },
        );
        // Called as the source emits the chunk, where nothing would catch
        // what the logger throws
        try {
          file.errorLogger(err);
        } catch (loggerError) {
          logger.error(loggerError);
        }
        callback(err);
      },
    });
    // pipe() neither fails the stream Fastify sends when the source fails,
    // nor destroys the source when Fastify destroys that stream (e.g. when
    // the client goes away)
    finished(stream, { writable: false }, err => {
      if (err) {
        checked.destroy(err);
      }
    });
    finished(checked, () => {
      if (!stream.readableEnded) {
        stream.destroy();
      }
    });
    return stream.pipe(checked);
  }

  /**
   * A reply around a raw response, e.g. the one middleware and the exception
   * filters of its errors get. When a stream it sends fails or the client goes
   * away, Fastify reads the request, server and logger of the reply, and runs
   * its error handler if no data was sent yet: these are those of the instance.
   */
  private createReplyForRawResponse(response: TRawResponse): TReply {
    const instance = this.instance as TInstance & Record<symbol, unknown>;
    const request = {
      raw: (response as { req?: unknown }).req ?? {},
      server: instance,
      log: instance.log,
      [kRouteContext]: {
        preSerialization: null,
        preValidation: [],
        preHandler: [],
        onSend: [this.closeConnectionOnShutdown],
        onError: [],
        server: instance,
        errorHandler: instance[kErrorHandler],
      },
    };
    return new Reply(response, request, instance.log);
  }

  private isNativeResponse(
    response: TRawResponse | TReply,
  ): response is TRawResponse {
    return !('status' in response);
  }

  private registerJsonContentParser(rawBody?: boolean) {
    const contentType = 'application/json';
    if (this.hasCustomBodyParser(contentType)) {
      return;
    }
    const withRawBody = !!rawBody;
    const { bodyLimit } = this.getInstance().initialConfig;

    this.useBodyParser(contentType, withRawBody, { bodyLimit });
  }

  private registerUrlencodedContentParser(rawBody?: boolean) {
    const contentType = 'application/x-www-form-urlencoded';
    if (this.hasCustomBodyParser(contentType)) {
      return;
    }
    const withRawBody = !!rawBody;
    const { bodyLimit } = this.getInstance().initialConfig;

    this.useBodyParser(contentType, withRawBody, { bodyLimit });
  }

  // A parser registered through `useBodyParser()` takes precedence over the
  // default one, including a RegExp or catch-all ('*') parser matching the type.
  private hasCustomBodyParser(contentType: string) {
    for (const type of this.registeredContentTypes) {
      if (type === '*' || type === contentType) {
        return true;
      }
      if (isString(type)) {
        continue;
      }
      type.lastIndex = 0;
      if (type.test(contentType)) {
        return true;
      }
    }
    return false;
  }

  // Fastify stores string content types trimmed and lower-cased.
  private normalizeContentType(type: string | RegExp) {
    return isString(type) ? type.trim().toLowerCase() : type;
  }

  private getDefaultBodyParser(
    type: string | RegExp,
  ): FastifyBodyParser<Buffer, TServer> | undefined {
    switch (this.normalizeContentType(type)) {
      case 'application/json':
        return (req, body, done) => {
          const { onProtoPoisoning, onConstructorPoisoning } =
            this.instance.initialConfig;
          const defaultJsonParser = this.instance.getDefaultJsonParser(
            onProtoPoisoning || 'error',
            onConstructorPoisoning || 'error',
          ) as FastifyBodyParser<string | Buffer, TServer>;
          defaultJsonParser(req, body, done);
        };
      case 'application/x-www-form-urlencoded':
        return (_req, body, done) => {
          const parsedBody = querystringParse(body.toString());
          // "fast-querystring" returns an object without a prototype, where
          // "__proto__" is an ordinary key: copied onto another object, it
          // would replace the prototype of that object. It is handled as in
          // a JSON body ("onProtoPoisoning"), with the NodeAdapter's message.
          const onProtoPoisoning =
            this.instance.initialConfig.onProtoPoisoning || 'error';
          if (
            onProtoPoisoning !== 'ignore' &&
            Object.hasOwn(parsedBody, '__proto__')
          ) {
            if (onProtoPoisoning === 'error') {
              done(
                new BadRequestException(
                  'Object contains forbidden prototype property',
                ),
                undefined,
              );
              return;
            }
            delete parsedBody['__proto__'];
          }
          done(null, parsedBody);
        };
      case 'text/plain':
        return (_req, body, done) => done(null, body.toString());
    }
  }

  private async registerMiddie() {
    this.isMiddieRegistered = true;
    await this.register(
      middie as unknown as Parameters<TInstance['register']>[0],
    );
    // middie gives each encapsulated context created from now on a copy of
    // the middleware of its parent, as it is at that time. As
    // `NestFactory.create()` registers middie before `main.ts` runs, a
    // plugin registered there with an awaited `register()` gets a context
    // without the Nest middleware `app.init()` registers later, so
    // `createMiddlewareFactory()` adds it to the contexts tracked here.
    this.trackMiddieContexts();
  }

  private trackMiddieContexts() {
    this.instance.addHook('onRegister', instance => {
      this.middieContexts.push(instance as TInstance);
    });
  }

  private getRequestOriginalUrl(rawRequest: TRawRequest) {
    return rawRequest.originalUrl || rawRequest.url!;
  }

  private injectRouteOptions(
    routerMethodKey: Uppercase<HTTPMethods> | string[],
    ...args: any[]
  ) {
    const handlerRef = args[args.length - 1];
    const isVersioned =
      !isUndefined(handlerRef.version) &&
      handlerRef.version !== VERSION_NEUTRAL;
    const routeConfig = Reflect.getMetadata(
      FASTIFY_ROUTE_CONFIG_METADATA,
      handlerRef,
    );

    const routeConstraints = Reflect.getMetadata(
      FASTIFY_ROUTE_CONSTRAINTS_METADATA,
      handlerRef,
    );

    const routeSchema = Reflect.getMetadata(
      FASTIFY_ROUTE_SCHEMA_METADATA,
      handlerRef,
    );

    const hasConfig = !isUndefined(routeConfig);
    const hasConstraints = !isUndefined(routeConstraints);
    const hasSchema = !isUndefined(routeSchema);
    const routeToInject: RouteOptions<TServer, TRawRequest, TRawResponse> &
      RouteShorthandOptions = {
      method: routerMethodKey,
      url: args[0],
      handler: this.requireNonEmptyParams(args[0], handlerRef),
      config: { [EMPTY_PARAMS_GUARD]: true } as object,
    };

    if (isString(routerMethodKey)) {
      this.addHttpMethod(routerMethodKey);
    }

    if (isVersioned || hasConstraints || hasConfig || hasSchema) {
      const isPathAndRouteTuple = args.length === 2;
      if (isPathAndRouteTuple) {
        const constraints = {
          ...(hasConstraints && routeConstraints),
          ...(isVersioned && {
            version: handlerRef.version,
          }),
        };

        const options = {
          constraints,
          ...(hasConfig && {
            config: {
              ...routeConfig,
              [EMPTY_PARAMS_GUARD]: true,
            },
          }),
          ...(hasSchema && {
            schema: routeSchema,
          }),
        };

        const routeToInjectWithOptions = { ...routeToInject, ...options };

        return this.instance.route(routeToInjectWithOptions);
      }
    }
    return this.instance.route(routeToInject);
  }

  private addHttpMethod(method: string) {
    if (!this.instance.supportedMethods.includes(method)) {
      this.instance.addHttpMethod(method, { hasBody: true });
    }
  }

  /**
   * Whether the router matched the request with an empty route parameter for
   * a route the application added to the Fastify instance itself. Such a
   * route answers the request, unlike the routes Nest registers (see
   * `requireNonEmptyParams()`), so middleware has to match it as well.
   */
  private hasUnguardedEmptyRouteParam(request: TRequest): boolean {
    const params = request.params as Record<string, string> | undefined;
    for (const name in params) {
      if (params[name] === '' && name !== '*') {
        const config = request.routeOptions?.config as unknown as
          Record<symbol, unknown> | undefined;
        return !config?.[EMPTY_PARAMS_GUARD];
      }
    }
    return false;
  }

  /**
   * "find-my-way" matches an empty path segment for a route parameter
   * ("/users//profile" -> { id: "" }), while "path-to-regexp", which
   * middleware paths (and the ExpressAdapter's routes) are matched with,
   * needs at least one character per parameter. Requests with an empty route
   * parameter are passed to the not-found handler instead, as with the
   * ExpressAdapter, so that middleware and routes always match the same
   * requests. Only the wildcard ("*") may be empty.
   */
  private requireNonEmptyParams<THandler extends Function>(
    url: unknown,
    handler: THandler,
  ): THandler {
    if (isString(url) && !url.includes(':')) {
      return handler;
    }
    const matchesRequest = isString(url)
      ? this.createRouteParamsMatcher(url)
      : undefined;
    const routeHandler = function (
      this: unknown,
      request: TRequest,
      reply: TReply,
    ) {
      const params = request.params as Record<string, string>;
      for (const name in params) {
        if (params[name] === '' && name !== '*') {
          reply.callNotFound();
          return;
        }
      }
      if (matchesRequest && !matchesRequest(request)) {
        reply.callNotFound();
        return;
      }
      return handler.call(this, request, reply);
    };
    Object.defineProperty(routeHandler, 'name', {
      configurable: true,
      value: handler.name,
    });
    return routeHandler as unknown as THandler;
  }

  /**
   * For a route path whose parameters "find-my-way" does not read as
   * path-to-regexp does, returns a function that matches the path of a
   * request as the middleware of that path is matched (see
   * `createMiddlewareFactory()`), which needs at least one character per
   * parameter:
   * - "find-my-way" keeps one value per parameter name, so for a route path
   *   that uses a name more than once ("/projects/:id/tasks/:id"),
   *   "request.params" only holds the last value, and an empty earlier one
   *   cannot be seen there;
   * - it ends a parameter name at "-", "." or "/" only, so ":lat,:lng" is a
   *   single parameter that matches any segment ("/geo/12"), which is also
   *   logged when the route is registered.
   * A route path that path-to-regexp cannot read gets no such function, as
   * `createMiddlewareFactory()` does not take that path either.
   */
  private createRouteParamsMatcher(
    url: string,
  ): ((request: TRequest) => boolean) | undefined {
    let matches: (pathname: string) => boolean;
    try {
      const path = LegacyRouteConverter.tryConvert(url, { logs: false });
      const misreadName = getMisreadParamName(url);
      const names = new Set<string>();
      let hasRepeatedName = false;
      const visit = (tokens: Token[]) => {
        for (const token of tokens) {
          if (token.type === 'group') {
            visit(token.tokens);
          } else if (token.type !== 'text') {
            hasRepeatedName ||= names.has(token.name);
            names.add(token.name);
          }
        }
      };
      visit(parse(path).tokens);
      // A case-insensitive router matches the text that follows a parameter
      // in its segment as written, so the next parameter may hold another
      // case of it ("/17-for-x-FOR-"), which the lower-cased path of the
      // middleware does not match
      const hasCaseFoldedText =
        this.getRouteMatchingOptions().caseSensitive === false &&
        hasCaseFoldedExclusion(pathToRegexp(path).regexp.source);
      if (!hasRepeatedName && misreadName === undefined && !hasCaseFoldedText) {
        return undefined;
      }
      ({ matches } = this.createPathMatcher(path));
      if (misreadName !== undefined) {
        this.logger.warn(
          `The router reads ":${misreadName}" in the route path "${url}" as one parameter, as a parameter name ends at "-", "." or "/" only. The route only serves the requests the path matches as written; separate its parameters with "-" or ".".`,
        );
      }
    } catch {
      return undefined;
    }
    return (request: TRequest) => {
      const rawUrl = this.getRequestOriginalUrl(request.raw as TRawRequest);
      const queryParamsIndex = rawUrl.indexOf('?');
      const pathname =
        queryParamsIndex >= 0 ? rawUrl.slice(0, queryParamsIndex) : rawUrl;
      return matches(this.sanitizeUrl(pathname));
    };
  }

  /**
   * Fastify still accepts the router options ("ignoreTrailingSlash",
   * "caseSensitive", ...) at the top level, but "initialConfig.routerOptions"
   * only reflects them when they are passed through "routerOptions". As the
   * adapter always passes "routerOptions" (for the version constraint), the
   * top-level values are folded in so that plugins relying on
   * "initialConfig.routerOptions" (like @fastify/middie) normalize request
   * paths exactly like the router does.
   */
  private getTopLevelRouterOptions(
    options?: FastifyServerOptions,
  ): NonNullable<FastifyServerOptions['routerOptions']> {
    const routerOptions: Record<string, unknown> = {};
    const routerOptionKeys = [
      'ignoreTrailingSlash',
      'ignoreDuplicateSlashes',
      'caseSensitive',
      'useSemicolonDelimiter',
      'maxParamLength',
      'allowUnsafeRegex',
    ] as const;
    for (const key of routerOptionKeys) {
      if (options?.[key] !== undefined) {
        routerOptions[key] = options[key];
      }
    }
    return routerOptions;
  }

  private sanitizeUrl(url: string): string {
    const initialConfig = this.instance.initialConfig as FastifyServerOptions;
    const routerOptions = (initialConfig.routerOptions ??
      {}) as Partial<FastifyServerOptions>;

    // Absolute-form request targets ("GET http://host/path HTTP/1.1") must be
    // resolved to their path before any other normalization, as the Fastify
    // router does, so that middleware and routes always match the same path.
    url = this.getPathFromRequestTarget(url);

    if (
      routerOptions.ignoreDuplicateSlashes ||
      initialConfig.ignoreDuplicateSlashes
    ) {
      url = this.removeDuplicateSlashes(url);
    }

    const { caseSensitive, ignoreTrailingSlash } =
      this.getRouteMatchingOptions();
    if (ignoreTrailingSlash) {
      url = this.trimLastSlash(url);
    }

    const { path } = safeDecodeURI(
      url,
      routerOptions.useSemicolonDelimiter ||
        initialConfig.useSemicolonDelimiter,
    );
    // Lower-cased once decoded, as the router does: "%E2%84%AA" (KELVIN
    // SIGN) only lower-cases to "k" then
    return caseSensitive ? path : path.toLowerCase();
  }

  private removeDuplicateSlashes(path: string) {
    const REMOVE_DUPLICATE_SLASHES_REGEXP = /\/\/+/g;
    return path.indexOf('//') !== -1
      ? path.replace(REMOVE_DUPLICATE_SLASHES_REGEXP, '/')
      : path;
  }

  private trimLastSlash(path: string) {
    if (path.length > 1 && path.charCodeAt(path.length - 1) === 47) {
      return path.slice(0, -1);
    }
    return path;
  }

  /**
   * Mirrors the absolute-form request target handling of "find-my-way".
   * Returns the path of an absolute-form target ("http://host/path" -> "/path",
   * "http://host?a=b" -> "/?a=b") and leaves any other request target
   * untouched.
   */
  private getPathFromRequestTarget(url: string): string {
    if (url.charCodeAt(0) === 47 /* '/' */) {
      return url;
    }
    const schemeEnd = url.indexOf('://');
    if (schemeEnd === -1) {
      return url;
    }
    const scheme = url.slice(0, schemeEnd).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return url;
    }
    const authorityStart = schemeEnd + 3;
    const pathStart = url.indexOf('/', authorityStart);
    if (pathStart === authorityStart || !URL.canParse(url)) {
      // Malformed target: the router rejects it before any middleware runs
      return url;
    }
    const queryStart = url.indexOf('?', authorityStart);
    if (queryStart !== -1 && (pathStart === -1 || queryStart < pathStart)) {
      // The query ends the authority, so a "/" in it does not start the path
      // ("http://host?a/users" -> "/?a/users"). "find-my-way" < 9.9.0, which
      // the router of a Fastify instance passed to the adapter may still be,
      // routes such a target as "/users". It is left untouched, so that it
      // is answered by the not-found handler (see `isRoutableRequestTarget()`).
      return pathStart === -1 ? `/${url.slice(queryStart)}` : url;
    }
    return pathStart === -1 ? '/' : url.slice(pathStart);
  }

  /**
   * Whether the request target is in origin-form ("/users") or in the
   * absolute-form of an "http(s)" URL ("http://host/users"), the only forms
   * middleware paths can match.
   *
   * Node.js accepts other targets too (e.g. "GET *users HTTP/1.1").
   * "find-my-way" < 9.10.2, which the router of a Fastify instance passed to
   * the adapter may still be, routes those as if their first character were
   * the leading "/" ("*users" is served by the "/users" route), while no
   * middleware path matches them, so the route would run without its
   * middleware. They are answered by the not-found handler instead, as with
   * the ExpressAdapter, whose router never matches a path that does not start
   * with "/". Later versions reject them (400) before any hook runs.
   *
   * That includes the asterisk-form "OPTIONS *" (RFC 9112, section 3.2.4),
   * which asks about the server as a whole rather than about a resource:
   * Nest has no handler for it, and "find-my-way" would serve it with the
   * "OPTIONS /" route.
   */
  private isRoutableRequestTarget(url: string | undefined): boolean {
    return !!url && this.getPathFromRequestTarget(url).charCodeAt(0) === 47;
  }

  private trackOpenConnections() {
    const track = (socket: Duplex) => {
      if (this.isClosing) {
        // Fastify runs its `preClose` hooks before it stops accepting
        // connections, so destroy anything that arrives in the meantime
        socket.destroy();
        return;
      }
      if (this.openConnections.has(socket)) {
        return;
      }
      this.openConnections.add(socket);
      socket.on('close', () => this.openConnections.delete(socket));
    };
    this.httpServer.on('connection', track);
    // Sockets accepted by the secondary servers Fastify binds for every
    // address `listen()` resolves to are only reachable through requests.
    // `inject()` requests carry a mock socket, which must not be tracked.
    this.instance.addHook('onRequest', (request, _reply, done) => {
      const socket = request.raw.socket;
      if (socket instanceof net.Socket) {
        track(socket);
      }
      done();
    });
  }

  private closeOpenConnections() {
    for (const socket of this.openConnections) {
      socket.destroy();
      this.openConnections.delete(socket);
    }
  }
}

function isWritableChunk(chunk: unknown): chunk is string | Uint8Array {
  return typeof chunk === 'string' || types.isUint8Array(chunk);
}

/**
 * Returns true when `err` is an "http-errors"-shaped error (body-parser, Express, etc.).
 * Mirrors the same check in BaseExceptionFilter.isHttpError().
 */
function isHttpError(
  err: unknown,
): err is { statusCode: number; message: string; expose: boolean } {
  return (
    isObject(err) &&
    err instanceof Error &&
    typeof (err as any).expose === 'boolean' &&
    typeof (err as any).statusCode === 'number' &&
    (err as any).status === (err as any).statusCode
  );
}

/** Node.js's error for a client that disconnects mid-body. */
function isRequestAbortedError(
  err: unknown,
): err is Error & { statusCode: number } {
  return (
    err instanceof Error &&
    err.message === 'aborted' &&
    'code' in err &&
    err.code === 'ECONNRESET' &&
    'statusCode' in err &&
    typeof err.statusCode === 'number'
  );
}
