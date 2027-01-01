import {
  BadRequestException,
  NotFoundException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  type NestApplicationOptions,
  RequestMethod,
  StreamableFile,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import {
  type CorsOptions,
  type CorsOptionsDelegate,
  type RouteInfo,
  type SecurityRequestHook,
  type VersionValue,
  addLeadingSlash,
  isFunction,
  isNil,
  isObject,
  isString,
  isUndefined,
  loadPackageSync,
  stripEndSlash,
} from '@nestjs/common/internal';
import { AbstractHttpAdapter } from '@nestjs/core';
import { LegacyRouteConverter } from '@nestjs/core/internal';
import cors from 'cors';
import encodeUrl from 'encodeurl';
import * as http from 'http';
import * as https from 'https';
import type {
  Chain as LightMyRequestChain,
  InjectOptions,
  Response as LightMyRequestResponse,
} from 'light-my-request';
import { createRequire } from 'module';
import { pathToRegexp } from 'path-to-regexp';
import serveStatic from 'serve-static';
import { Duplex, Readable, Writable } from 'stream';
import type { NestNodeApplication } from '../interfaces/nest-node-application.interface.js';
import type {
  NestNodeBodyParserOptionsFor,
  NestNodeBodyParserType,
} from '../interfaces/nest-node-body-parser.interface.js';
import type { NodeAdapterOptions } from '../interfaces/node-adapter-options.interface.js';
import type { ServeStaticOptions } from '../interfaces/serve-static-options.interface.js';
import * as bodyParsers from '../body-parser/body-parser.js';
import {
  createUriTooLongError,
  NodeRouter,
  PARAM_TOO_LONG_KEY,
} from '../router/node-router.js';
import {
  MAX_PARAM_LENGTH,
  type RouteTableOptions,
} from '../router/route-table.js';
import { getRoutingPath } from '../router/utils.js';
import { createRequestClass } from './configured-request.js';
import { type NodeViewOptions, ViewRenderer } from '../views/view-renderer.js';
import {
  endWithoutBody,
  isBinaryBody,
  NodeRequest,
  NodeResponse,
  omitInvalidTrailer,
  REPLY_HEADERS,
  ROUTE_ERROR_HANDLER,
  SHUTTING_DOWN,
  toBytes,
} from './node-request.js';
import { getMediaTypeVersion } from './utils/get-media-type-version.util.js';
import { onResponseClose } from './utils/on-response-close.util.js';
import { removeContentHeaders } from './utils/remove-content-headers.util.js';
import { setTextContentType } from './utils/set-text-content-type.util.js';
import { toWritableChunks } from './utils/to-writable-chunks.util.js';

type StreamableHandlerResponse = Parameters<StreamableFile['errorHandler']>[1];

type VersionedRoute = <
  TRequest extends Record<string, any> = any,
  TResponse = any,
>(
  req: TRequest,
  res: TResponse,
  next: () => void,
) => any;

const METHODS_BY_REQUEST_METHOD: Record<RequestMethod, string | null> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.ALL]: null,
  [RequestMethod.OPTIONS]: 'OPTIONS',
  [RequestMethod.HEAD]: 'HEAD',
  [RequestMethod.SEARCH]: 'SEARCH',
  [RequestMethod.PROPFIND]: 'PROPFIND',
  [RequestMethod.PROPPATCH]: 'PROPPATCH',
  [RequestMethod.MKCOL]: 'MKCOL',
  [RequestMethod.COPY]: 'COPY',
  [RequestMethod.MOVE]: 'MOVE',
  [RequestMethod.LOCK]: 'LOCK',
  [RequestMethod.UNLOCK]: 'UNLOCK',
  [RequestMethod.QUERY]: 'QUERY',
};

// Covers "application/json" and the "+json" structured syntax suffix (RFC 6839),
// e.g. "application/problem+json", with or without parameters.
function isJsonContentType(contentType: string): boolean {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return (
    mediaType.startsWith('application/json') || mediaType.endsWith('+json')
  );
}

function rawBodyVerifier(req: NodeRequest, _res: unknown, buffer: Buffer) {
  if (Buffer.isBuffer(buffer)) {
    req.rawBody = buffer;
  }
  return true;
}

function getBodyParserOptions<T extends object>(rawBody: boolean, options?: T) {
  return rawBody ? { ...options, verify: rawBodyVerifier } : options || {};
}

function setFinalHeaders(res: NodeResponse) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/**
 * HTTP adapter built directly on the Node.js `http`/`https` modules, with no
 * third-party framework in between.
 *
 * Handlers receive the native `IncomingMessage`/`ServerResponse` objects
 * (see {@link NodeRequest} and {@link NodeResponse}), routes are matched
 * through a radix tree, and route paths use the same syntax as with the
 * Express adapter. Connect-style `(req, res, next)` middleware works as long
 * as it relies on the Node.js request and response APIs, or on the small
 * Express-compatible subset `NodeRequest` and `NodeResponse` provide.
 *
 * @publicApi
 */
export class NodeAdapter extends AbstractHttpAdapter<
  http.Server | https.Server,
  NodeRequest,
  NodeResponse
> {
  declare protected readonly __nestApplicationType: NestNodeApplication;
  declare protected instance: NodeRouter;
  private readonly logger = new Logger(NodeAdapter.name);
  private readonly openConnections = new Set<Duplex>();
  private readonly registeredPrefixes = new Set<string>();
  private readonly views = new ViewRenderer();
  // By prototype of a light-my-request request or response (see inject())
  private readonly injectedPrototypes = new WeakMap<object, object>();
  private isShuttingDown = false;
  private return503OnClosing = false;
  private onRequestHook?: (
    req: NodeRequest,
    res: NodeResponse,
    done: (err?: Error) => void,
  ) => Promise<void> | void;
  private onResponseHook?: (
    req: NodeRequest,
    res: NodeResponse,
  ) => Promise<void> | void;

  // The class of the requests of the server (see createRequestClass())
  private readonly requestClass: typeof NodeRequest;

  /**
   * @param routerOrOptions The adapter's options, or the `NodeRouter` to use
   * (one is created by default).
   */
  constructor(routerOrOptions?: NodeRouter | NodeAdapterOptions) {
    super();
    const options =
      routerOrOptions instanceof NodeRouter ? {} : (routerOrOptions ?? {});
    this.requestClass = createRequestClass(options);
    const router =
      routerOrOptions instanceof NodeRouter
        ? routerOrOptions
        : new NodeRouter((err, req, res) => this.finalHandler(err, req, res), {
            maxParamLength: options.maxParamLength,
          });
    if (this.requestClass !== NodeRequest) {
      // For the requests of another server the router handles
      router.requestPrototype = this.requestClass.prototype;
    }
    router.onShadowedRoute = ({ method, path, by }) =>
      this.logger.warn(
        `Route "${method ?? 'ALL'} ${path}" may not be reached for the paths that "${by.method ?? 'ALL'} ${by.path}" also matches, which go to the latter. Give one of the two routes a path the other cannot match.`,
      );
    this.setInstance(router);
  }

  /**
   * Registers a request hook. Call `done()` to continue processing the request,
   * or `done(err)` to hand an error to the error handlers; resolving the
   * returned promise does not continue it. Only the first completion counts.
   * Errors after `done()` are logged without advancing the request again.
   */
  public setOnRequestHook(
    onRequestHook: (
      req: NodeRequest,
      res: NodeResponse,
      done: (err?: Error) => void,
    ) => Promise<void> | void,
  ) {
    this.onRequestHook = onRequestHook;
  }

  /**
   * Registers a hook to run after the response has been sent.
   * Thrown errors and rejected promises are logged.
   */
  public setOnResponseHook(
    onResponseHook: (
      req: NodeRequest,
      res: NodeResponse,
    ) => Promise<void> | void,
  ) {
    this.onResponseHook = onResponseHook;
  }

  /**
   * Runs the hook as the first middleware (see
   * `AbstractHttpAdapter.registerSecurityHook()`), and for the requests the
   * router rejects before any middleware runs (a malformed URL, answered
   * with a 400), for its headers, as the FastifyAdapter does for the errors
   * its router answers itself.
   */
  public registerSecurityHook(hook: SecurityRequestHook<NodeRequest>) {
    this.instance.onRejectedTarget = (req: NodeRequest, res: NodeResponse) => {
      try {
        hook(req, res);
      } catch {
        // The request is rejected either way, and a throw here would escape
        // the router
      }
    };
    return super.registerSecurityHook(hook);
  }

  public reply(response: NodeResponse, body: any, statusCode?: number) {
    if (!isNil(statusCode)) {
      response.statusCode = statusCode;
    }
    if (isNil(body)) {
      // A res.send() a middleware wrapped sees the empty reply as well, as
      // with Express
      if (response.send !== NodeResponse.prototype.send) {
        return response.send();
      }
      if (endWithoutBody(response)) {
        return;
      }
      return response.end();
    }
    if (body instanceof StreamableFile) {
      // A stream that failed before the reply (e.g. while an interceptor
      // awaited) has already emitted its 'error' event, and one destroyed
      // without an error emits nothing more, so piping either of them would
      // never end the response
      const earlyError = getEarlyStreamError(body.getStream());
      if (earlyError) {
        return body.errorHandler(
          earlyError,
          this.toStreamableHandlerResponse(response),
        );
      }
      // No body for a 204, 205 or 304 (RFC 9110), as for any other body
      if (endWithoutBody(response)) {
        return body.getStream().destroy();
      }
      this.applyStreamHeaders(response, body);
      const stream = body.getStream();
      // A file closed before EOF can emit 'close' without 'error' or 'end',
      // leaving the response waiting for a chunk that will never arrive.
      const onSourceClose = () => {
        const err = getEarlyStreamError(stream);
        if (err) {
          this.handleStreamError(body, err, response);
        }
      };
      stream.once('close', onSourceClose);
      // Not every stream sets "readableEnded" (e.g. streamx, which tar-stream
      // uses), so a source that ended must not count as closed early.
      stream.once('end', () => stream.removeListener('close', onSourceClose));
      stream.once('error', err => {
        stream.removeListener('close', onSourceClose);
        this.handleStreamError(body, err, response);
      });
      // pipe() leaves the source open when the client disconnects early, or
      // while the response waits behind others pipelined on the connection
      onResponseClose(response, () => {
        stream.removeListener('close', onSourceClose);
        if (!stream.readableEnded) {
          stream.destroy();
        }
      });
      // Node discards the body of a HEAD response without ever applying
      // backpressure, so piping would read the whole source. The response
      // ends once the source is readable or has ended instead, which still
      // leaves an error opening it (e.g. a missing file) to the error handler.
      if (response.req?.method === 'HEAD') {
        // Called from a stream listener, where nothing else would catch a
        // throw from committing the headers (e.g. an invalid status message)
        const end = () => {
          try {
            response.end();
          } catch (err) {
            this.handleStreamError(body, err, response);
          }
        };
        if (stream.readableEnded) {
          end();
        } else {
          stream.once('readable', end).once('end', end);
        }
        return response.on('error', (err: Error) => body.errorLogger(err));
      }
      return toWritableChunks(stream, 'A StreamableFile')
        .pipe<Writable>(response)
        .on('error', (err: Error) => body.errorLogger(err));
    }
    // JSON.stringify() sends the enumerable properties of an Error, e.g. the
    // request config of an HTTP client error
    if (
      body instanceof Error &&
      response.statusCode >= HttpStatus.BAD_REQUEST
    ) {
      body = {
        statusCode: response.statusCode,
        message: http.STATUS_CODES[response.statusCode] ?? 'Error',
      };
    }
    const responseContentType = response.getHeader('Content-Type');
    if (
      typeof responseContentType === 'string' &&
      !isJsonContentType(responseContentType) &&
      (body?.statusCode >= HttpStatus.BAD_REQUEST ||
        // A custom error body (e.g. "new HttpException({ ... }, 404)") need
        // not have a "statusCode" of its own
        (isObject(body) &&
          !isBinaryBody(body) &&
          !isNil(statusCode) &&
          statusCode >= HttpStatus.BAD_REQUEST))
    ) {
      this.logger.warn(
        "Content-Type doesn't match Reply body, you might need a custom ExceptionFilter for non-JSON responses",
      );
      // With the charset Express' res.json() ends up sending
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    // Middleware written for Express wraps res.send() or res.json() to log or
    // reshape the body: reply through them then, as the Express adapter does
    if (
      response.send !== NodeResponse.prototype.send ||
      response.json !== NodeResponse.prototype.json
    ) {
      return isObject(body) && !isBinaryBody(body)
        ? response.json(body)
        : response.send(isBinaryBody(body) ? body : String(body));
    }
    // Buffers, typed arrays, DataViews and ArrayBuffers go out as binary,
    // as with Fastify
    if (isBinaryBody(body)) {
      return this.writeBody(
        response,
        toBytes(body),
        'application/octet-stream',
      );
    }
    if (isObject(body)) {
      return this.writeBody(
        response,
        JSON.stringify(body) ?? '',
        'application/json; charset=utf-8',
      );
    }
    return this.writeBody(response, String(body), 'text/plain; charset=utf-8');
  }

  public status(response: NodeResponse, statusCode: number) {
    response.statusCode = statusCode;
    return response;
  }

  public end(response: NodeResponse, message?: string) {
    return response.end(message);
  }

  public async render(response: NodeResponse, view: string, options: any) {
    if (!this.views.isConfigured()) {
      throw new InternalServerErrorException(
        'No view engine is configured; call app.setViewEngine() to use @Render().',
      );
    }
    // As with Express' res.render(): the data the handler returns wins over
    // res.locals, then app.setLocal() values, then the engine's defaultContext
    const html = await this.views.render(view, {
      ...response.locals,
      ...options,
    });
    // Through a res.send() a middleware wrapped, as with Express' res.render()
    if (response.send !== NodeResponse.prototype.send) {
      if (!response.hasHeader('Content-Type')) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
      }
      return response.send(html);
    }
    return this.writeBody(response, html, 'text/html; charset=utf-8');
  }

  public redirect(response: NodeResponse, statusCode: number, url: string) {
    // With the short body and "Vary: Accept" Express sends (@Redirect())
    response.redirect(statusCode, url);
  }

  public setErrorHandler(handler: Function, prefix?: string) {
    return this.use(handler);
  }

  public setNotFoundHandler(
    handler: Function,
    prefix?: string,
    excludedRoutes?: RouteInfo[],
  ) {
    // A request no route matched only because of a parameter's length gets
    // a 414 rather than a 404, as with Fastify (see NodeAdapterOptions)
    const notFound = (req: NodeRequest, res: NodeResponse, next: Function) =>
      (req as any)[PARAM_TOO_LONG_KEY]
        ? next(createUriTooLongError())
        : handler(req, res, next);
    const normalizedPrefix = this.normalizePrefix(prefix);
    if (normalizedPrefix) {
      this.registeredPrefixes.add(normalizedPrefix);
      this.use(normalizedPrefix, notFound);
      // Excluded routes live at the root, out of the prefix mount's reach.
      for (const route of excludedRoutes ?? []) {
        this.instance.useExact(
          undefined,
          addLeadingSlash(route.path),
          notFound,
        );
      }
      return;
    }
    return this.use((req: NodeRequest, res: NodeResponse, next: Function) => {
      // When multiple apps share this adapter, skip requests that belong to
      // another app's prefix (see the ExpressAdapter).
      const path = getRoutingPath(req.url!);
      for (const registeredPrefix of this.registeredPrefixes) {
        if (
          path === registeredPrefix ||
          path.startsWith(`${registeredPrefix}/`)
        ) {
          return next();
        }
      }
      return notFound(req, res, next);
    });
  }

  public isHeadersSent(response: NodeResponse): boolean {
    return response.headersSent;
  }

  public getHeader(response: NodeResponse, name: string) {
    return response.getHeader(name);
  }

  public setHeader(response: NodeResponse, name: string, value: string) {
    return response.set(name, value);
  }

  public appendHeader(response: NodeResponse, name: string, value: string) {
    // Into a new list, as Express does: Node's own appendHeader() pushes onto
    // the array a setHeader() was given, which the app may reuse
    return response.append(name, value);
  }

  public normalizePath(path: string): string {
    try {
      const convertedPath = LegacyRouteConverter.tryConvert(path);
      // Call "pathToRegexp" to trigger a TypeError if the path is invalid
      pathToRegexp(convertedPath);
      return convertedPath;
    } catch (e) {
      if (e instanceof TypeError) {
        LegacyRouteConverter.printError(path);
      }
      throw e;
    }
  }

  public listen(port: string | number, callback?: () => void): http.Server;
  public listen(
    port: string | number,
    hostname: string,
    callback?: () => void,
  ): http.Server;
  public listen(port: any, ...args: any[]): http.Server {
    return this.httpServer.listen(port, ...args);
  }

  /**
   * Injects a fake request into the application with light-my-request, as
   * the FastifyAdapter does, so it is answered without a socket or a
   * listening server (`app.init()` is enough).
   */
  public inject(): LightMyRequestChain;
  public inject(opts: InjectOptions | string): Promise<LightMyRequestResponse>;
  public inject(
    opts?: InjectOptions | string,
  ): LightMyRequestChain | Promise<LightMyRequestResponse> {
    // Loaded on first use, as it mostly serves tests. Bundlers such as esbuild
    // cannot follow createRequire(), so applications bundling a call to
    // inject() have to mark light-my-request as external.
    const lightMyRequest = loadPackageSync(
      'light-my-request',
      NodeAdapter.name,
      () => createRequire(import.meta.url)('light-my-request'),
    );
    const dispatch = (req: http.IncomingMessage, res: http.ServerResponse) => {
      // light-my-request overrides stream methods on the prototypes of its
      // request and response, which the router would replace with those of
      // NodeRequest and NodeResponse
      this.setInjectedPrototype(req, this.requestClass.prototype);
      this.setInjectedPrototype(res, NodeResponse.prototype);
      const socket = req.socket as any;
      // Where res.sendFile() finds the error handlers (see initHttpServer())
      socket.server ??= this.httpServer;
      // finalHandler() destroys the socket of a response it cannot finish
      socket.destroy ??= (error?: Error) => res.destroy(error);
      this.handleRequest(req as NodeRequest, res as NodeResponse);
    };
    return lightMyRequest(dispatch, opts);
  }

  public beforeClose() {
    this.markShuttingDown();
  }

  public close() {
    this.markShuttingDown();
    this.closeOpenConnections();

    if (!this.httpServer) {
      return undefined;
    }
    return new Promise(resolve => this.httpServer.close(resolve));
  }

  public useStaticAssets(path: string, options?: ServeStaticOptions) {
    if (isFunction(options?.setHeaders)) {
      options = { ...options, setHeaders: this.guardSetHeaders(options) };
    }
    const serve = serveFiles(serveStatic(path, options));
    if (options?.prefix) {
      return this.use(options.prefix, serve);
    }
    return this.use(serve);
  }

  public setViewEngine(options: NodeViewOptions | string) {
    this.views.setEngine(options);
    return this;
  }

  public setBaseViewsDir(path: string | string[]) {
    this.views.setBaseViewsDir(path);
    return this;
  }

  /**
   * Sets a value every view rendered with `@Render()` gets, as with
   * `app.setLocal()` on Express (`app.locals`); `res.locals` and the data the
   * handler returns win over it.
   */
  public setLocal(key: string, value: any) {
    this.views.setLocal(key, value);
    return this;
  }

  public getRequestHostname(request: NodeRequest): string | undefined {
    return request.hostname;
  }

  public getRequestMethod(request: NodeRequest): string {
    return request.method!;
  }

  public getRequestUrl(request: NodeRequest): string {
    return request.originalUrl ?? request.url!;
  }

  public enableCors(options?: CorsOptions | CorsOptionsDelegate<any>) {
    // The cors package drops what the options delegate and the origin
    // function return, so the rejection of an async one would go unhandled.
    // It fails the request through the function's callback instead.
    const withOrigin = (corsOptions: CorsOptions | undefined) =>
      isFunction(corsOptions?.origin)
        ? {
            ...corsOptions,
            origin: this.observeCorsCallback(corsOptions.origin),
          }
        : corsOptions;
    if (isFunction(options)) {
      const delegate = this.observeCorsCallback(options);
      return this.use(
        cors((req: any, callback: Function) =>
          delegate(req, (err: Error | null, corsOptions?: CorsOptions) =>
            callback(err, withOrigin(corsOptions)),
          ),
        ),
      );
    }
    return this.use(cors(withOrigin(options) as any));
  }

  private guardSetHeaders(options: ServeStaticOptions) {
    const { setHeaders } = options;
    const logger = this.logger;
    // send calls it from a file system callback, where nothing else would
    // catch a throw. The response is destroyed, as send goes on to stream
    // the file once it returns.
    return function (this: unknown, res: any, path: string, stat: any) {
      try {
        const result = setHeaders!.call(this, res, path, stat);
        if (result && typeof result.then === 'function') {
          result.then(undefined, (err: unknown) => logger.error(err));
        }
      } catch (err) {
        logger.error(err);
        res.destroy();
      }
    };
  }

  private observeCorsCallback(fn: Function) {
    return (arg: unknown, callback: Function) => {
      let completed = false;
      const callbackOnce = (err: Error | null, value?: unknown) => {
        if (completed) {
          if (err) {
            this.logger.error(err);
          }
          return;
        }
        completed = true;
        callback(err, value);
      };
      const result = fn(arg, callbackOnce);
      if (result && typeof result.then === 'function') {
        result.then(undefined, (err: unknown) =>
          callbackOnce(
            err instanceof Error ? err : new Error('CORS callback failed'),
          ),
        );
      }
    };
  }

  public createMiddlewareFactory(
    requestMethod: RequestMethod,
  ): (path: string, callback: Function) => any {
    // Routes passed to "forRoutes()" as plain strings come with no method
    // (-1). As with the ExpressAdapter (which falls back to "use()"), the
    // middleware is then mounted on the path, and runs for every sub-path.
    const isMount = !(requestMethod in METHODS_BY_REQUEST_METHOD);
    const method = METHODS_BY_REQUEST_METHOD[requestMethod] ?? undefined;
    return (path: string, callback: Function) => {
      try {
        // The core marks an exact-match path with a trailing "$" (e.g. "/api$")
        const isExactPath = path.endsWith('$');
        const convertedPath = LegacyRouteConverter.tryConvert(
          isExactPath ? path.slice(0, -1) : path,
        );
        // "/api" also matches "/api/", which the wildcard path registered next
        // to it may match too ("/api/{*path}" does, "/api/*path" does not).
        // The core runs the middleware for the first of its paths that
        // matches a request only.
        return isMount && !isExactPath
          ? this.instance.use(convertedPath, callback)
          : this.instance.useExact(method, convertedPath, callback);
      } catch (e) {
        if (e instanceof TypeError) {
          LegacyRouteConverter.printError(path);
        }
        throw e;
      }
    };
  }

  public initHttpServer(options: NestApplicationOptions) {
    const serverOptions = {
      IncomingMessage: this.requestClass,
      ServerResponse: NodeResponse,
    } as http.ServerOptions<typeof NodeRequest, typeof NodeResponse>;
    const listener = (req: NodeRequest, res: NodeResponse) =>
      this.handleRequest(req, res);

    this.httpServer = options?.httpsOptions
      ? https.createServer(
          { ...options.httpsOptions, ...serverOptions } as https.ServerOptions,
          listener as http.RequestListener,
        )
      : http.createServer(serverOptions, listener);
    // Where res.sendFile() hands its errors (see ROUTE_ERROR_HANDLER); a
    // directory answers like an unmatched route, as with Express
    (this.httpServer as any)[ROUTE_ERROR_HANDLER] = (
      err: any,
      req: NodeRequest,
      res: NodeResponse,
    ) =>
      this.instance.handleError(
        err?.code === 'EISDIR'
          ? new NotFoundException(
              `Cannot ${req.method} ${this.getRequestUrl(req)}`,
            )
          : err,
        req,
        res,
      );

    this.return503OnClosing = !!options?.return503OnClosing;
    // The first layer of the router: NestApplication calls initHttpServer()
    // before any middleware is registered, so requests are turned away while
    // the shutdown hooks run (beforeClose()) before Nest middleware runs
    if (options?.return503OnClosing) {
      this.use((req: NodeRequest, res: NodeResponse, next: Function) => {
        if (this.isShuttingDown) {
          res.setHeader('Connection', 'close');
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.statusCode = 503;
          res.end('Service Unavailable');
        } else {
          next();
        }
      });
    }

    if (options?.forceCloseConnections) {
      this.trackOpenConnections();
    }
  }

  public registerParserMiddleware(prefix?: string, rawBody?: boolean) {
    if (!this.instance.hasMiddleware('jsonParser')) {
      this.use(bodyParsers.json(getBodyParserOptions(!!rawBody)));
    }
    if (!this.instance.hasMiddleware('urlencodedParser')) {
      this.use(
        bodyParsers.urlencoded(
          getBodyParserOptions(!!rawBody, { extended: true }),
        ),
      );
    }
  }

  public useBodyParser<ParserType extends NestNodeBodyParserType>(
    type: ParserType,
    rawBody: boolean,
    options?: NestNodeBodyParserOptionsFor<ParserType>,
  ): this {
    const parser = (bodyParsers[type] as Function)(
      getBodyParserOptions(rawBody, options),
    );
    this.use(parser);
    return this;
  }

  public getType(): string {
    return 'node';
  }

  public isRouteOrderSensitive(): boolean {
    // Routes are matched by specificity (static > parametric > wildcard), as
    // with Fastify, regardless of the registration order.
    return false;
  }

  // The return type is spelled out (rather than "RouteMatchingOptions") so
  // that the declarations still compile against an older "@nestjs/common"
  public getRouteMatchingOptions(): {
    caseSensitive: boolean;
    ignoreTrailingSlash: boolean;
    maxParamLength: number;
  } {
    // Like the router (see RouteTable): "/Users" is not "/users", "/users/"
    // is served by the "/users" route, and a parameter longer than the limit
    // is served by another route
    const { routeTableOptions } = this.getInstance() as unknown as {
      routeTableOptions?: RouteTableOptions;
    };
    return {
      caseSensitive: true,
      ignoreTrailingSlash: true,
      maxParamLength: routeTableOptions?.maxParamLength ?? MAX_PARAM_LENGTH,
    };
  }

  public applyVersionFilter(
    handler: Function,
    version: VersionValue,
    versioningOptions: VersioningOptions,
  ): VersionedRoute {
    const callNextHandler: VersionedRoute = (req, res, next) => {
      if (!next) {
        throw new InternalServerErrorException(
          'HTTP adapter does not support filtering on version',
        );
      }
      return next();
    };

    if (
      version === VERSION_NEUTRAL ||
      // URL Versioning is done via the path, so the filter continues forward
      versioningOptions.type === VersioningType.URI
    ) {
      return (req, res, next) => handler(req, res, next);
    }

    if (versioningOptions.type === VersioningType.CUSTOM) {
      return (req, res, next) => {
        const extractedVersion = versioningOptions.extractor(req);

        if (Array.isArray(version)) {
          // No version was supplied
          if (
            version.includes(VERSION_NEUTRAL) &&
            (isUndefined(extractedVersion) ||
              (Array.isArray(extractedVersion) && !extractedVersion.length))
          ) {
            return handler(req, res, next);
          }
          if (
            Array.isArray(extractedVersion) &&
            version.filter(v => extractedVersion.includes(v as string)).length
          ) {
            return handler(req, res, next);
          }
          if (
            isString(extractedVersion) &&
            version.includes(extractedVersion)
          ) {
            return handler(req, res, next);
          }
        } else if (isString(version)) {
          if (
            Array.isArray(extractedVersion) &&
            extractedVersion.includes(version)
          ) {
            return handler(req, res, next);
          }
          if (isString(extractedVersion) && version === extractedVersion) {
            return handler(req, res, next);
          }
        }
        return callNextHandler(req, res, next);
      };
    }

    if (versioningOptions.type === VersioningType.MEDIA_TYPE) {
      return (req, res, next) => {
        const acceptHeaderValue: string | string[] | undefined =
          req.headers?.['accept'];
        const headerVersion = getMediaTypeVersion(
          acceptHeaderValue,
          versioningOptions.key,
        );
        if (isUndefined(headerVersion)) {
          if (Array.isArray(version) && version.includes(VERSION_NEUTRAL)) {
            return handler(req, res, next);
          }
        } else if (Array.isArray(version)) {
          if (version.includes(headerVersion)) {
            return handler(req, res, next);
          }
        } else if (isString(version) && version === headerVersion) {
          return handler(req, res, next);
        }
        return callNextHandler(req, res, next);
      };
    }

    if (versioningOptions.type === VersioningType.HEADER) {
      return (req, res, next) => {
        const customHeaderVersionParameter: string | undefined =
          req.headers?.[versioningOptions.header.toLowerCase()];
        if (isUndefined(customHeaderVersionParameter)) {
          if (Array.isArray(version) && version.includes(VERSION_NEUTRAL)) {
            return handler(req, res, next);
          }
        } else if (Array.isArray(version)) {
          if (version.includes(customHeaderVersionParameter)) {
            return handler(req, res, next);
          }
        } else if (
          isString(version) &&
          version === customHeaderVersionParameter
        ) {
          return handler(req, res, next);
        }
        return callNextHandler(req, res, next);
      };
    }

    throw new Error('Unsupported versioning options');
  }

  public mapException(error: unknown): unknown {
    if (error instanceof HttpException) {
      return error;
    }
    // SyntaxError is thrown by the JSON body parser when given invalid JSON,
    // URIError by the router when the request target has an invalid
    // percent-encoding (e.g. "%FF"). Both set a 400 status. One without it
    // comes from server code (e.g. a middleware passed to "app.use()"), and
    // its message may hold internal details. It stays unmapped, so the
    // built-in filter answers it with a generic 500 and logs it.
    if (
      (error instanceof SyntaxError || error instanceof URIError) &&
      (error as { status?: unknown }).status === HttpStatus.BAD_REQUEST
    ) {
      return new BadRequestException(error.message, { cause: error });
    }
    // As with Express and Fastify: http-errors-style client errors (those of
    // the body parsers, such as a body that is too large, and of many Express
    // middleware) reach exception filters as an HttpException with their
    // status, and the original error as its cause. A 5xx one is a server
    // fault: it stays unmapped, so the built-in exception filter logs it.
    if (
      isHttpError(error) &&
      error.statusCode < HttpStatus.INTERNAL_SERVER_ERROR
    ) {
      return new HttpException(
        // An error that must not reach the client only gets a status text,
        // like the built-in exception filter answers it
        error.expose === false
          ? (http.STATUS_CODES[error.statusCode] ?? 'Internal server error')
          : error.message,
        error.statusCode,
        { cause: error },
      );
    }
    return error;
  }

  private handleRequest(req: NodeRequest, res: NodeResponse) {
    if (this.onResponseHook) {
      res.on('finish', () => {
        // The response is gone: an error can only be logged, and must not
        // become an unhandled rejection (as with the ExpressAdapter)
        try {
          const result = this.onResponseHook!.call(this, req, res);
          if (result && typeof result.then === 'function') {
            result.then(undefined, err => this.logger.error(err));
          }
        } catch (err) {
          this.logger.error(err);
        }
      });
    }
    if (this.onRequestHook) {
      return this.runRequestHook(req, res);
    }
    this.instance.handle(req, res);
  }

  // As with the ExpressAdapter: only the first completion routes the request
  // (or hands its error to the error handlers), later errors are logged
  private runRequestHook(req: NodeRequest, res: NodeResponse) {
    let completed = false;
    const doneOnce = (err?: unknown) => {
      if (completed) {
        if (err) {
          this.logger.error(err);
        }
        return;
      }
      completed = true;
      if (err) {
        return this.instance.handleError(err, req, res);
      }
      this.instance.handle(req, res);
    };
    try {
      const result = this.onRequestHook!.call(this, req, res, doneOnce);
      if (result && typeof result.then === 'function') {
        result.then(undefined, err =>
          doneOnce(err || new Error('Request hook failed')),
        );
      }
    } catch (err) {
      doneOnce(err || new Error('Request hook failed'));
    }
  }

  private setInjectedPrototype(target: object, base: object) {
    const own = Object.getPrototypeOf(target);
    let prototype = this.injectedPrototypes.get(own);
    if (!prototype) {
      const { constructor: _, ...methods } =
        Object.getOwnPropertyDescriptors(own);
      const writeHead: ((...args: unknown[]) => unknown) | undefined =
        methods.writeHead?.value;
      if (writeHead) {
        // It calls the one of ServerResponse, past NodeResponse.writeHead()
        methods.writeHead.value = function (
          this: http.ServerResponse,
          ...args: unknown[]
        ) {
          return omitInvalidTrailer(this, () => writeHead.apply(this, args));
        };
      }
      prototype = Object.create(base, methods) as object;
      this.injectedPrototypes.set(own, prototype);
    }
    Object.setPrototypeOf(target, prototype);
  }

  private finalHandler(err: any, req: NodeRequest, res: NodeResponse) {
    if (res.headersSent) {
      req.socket.destroy();
      return;
    }
    if (err !== undefined) {
      const statusCode = err?.statusCode ?? err?.status;
      res.statusCode =
        statusCode >= 400 && statusCode < 600
          ? statusCode
          : HttpStatus.INTERNAL_SERVER_ERROR;
      if (res.statusCode >= 500) {
        this.logger.error(err?.stack ?? err);
      }
      setFinalHeaders(res);
      res.end(http.STATUS_CODES[res.statusCode]);
      return;
    }
    // Requests outside the global prefix. As with Express' final handler, the
    // path is echoed back as received (percent-encoded, never decoded) and
    // the browser told not to sniff or run anything in the response
    const url = req.originalUrl ?? req.url!;
    const queryIndex = url.indexOf('?');
    const path = queryIndex === -1 ? url : url.slice(0, queryIndex);
    res.statusCode = HttpStatus.NOT_FOUND;
    setFinalHeaders(res);
    res.end(`Cannot ${req.method} ${encodeUrl(path)}`);
  }

  private normalizePrefix(prefix?: string): string {
    return stripEndSlash(addLeadingSlash(prefix));
  }

  // From now on, responses close their connection (see
  // NodeResponse.writeHead()), unless return503OnClosing is to answer the
  // requests that reuse it
  private markShuttingDown() {
    this.isShuttingDown = true;
    if (this.httpServer && !this.return503OnClosing) {
      (this.httpServer as any)[SHUTTING_DOWN] = true;
    }
  }

  private trackOpenConnections() {
    this.httpServer.on('connection', (socket: Duplex) => {
      this.openConnections.add(socket);
      socket.on('close', () => this.openConnections.delete(socket));
    });
  }

  private closeOpenConnections() {
    for (const socket of this.openConnections) {
      socket.destroy();
      this.openConnections.delete(socket);
    }
  }

  // Writes the default headers in a single "writeHead()" call, cheaper than
  // one "setHeader()" per header, with an explicit "Content-Length" (also
  // sent in answer to HEAD requests, which carry no body).
  private writeBody(
    response: NodeResponse,
    payload: string | Uint8Array,
    defaultContentType: string,
  ) {
    if (endWithoutBody(response)) {
      return;
    }
    const contentType = response.getHeader('Content-Type');
    if (typeof payload === 'string' && contentType !== undefined) {
      setTextContentType(response, defaultContentType);
    }
    const contentLength =
      typeof payload === 'string'
        ? Buffer.byteLength(payload)
        : payload.byteLength;
    // A "Transfer-Encoding" forbids a "Content-Length", as Express knows
    const length = response.hasHeader('Transfer-Encoding')
      ? {}
      : { 'Content-Length': contentLength };
    response.writeHead(
      response.statusCode,
      contentType === undefined
        ? { 'Content-Type': defaultContentType, ...length }
        : length,
    );
    // Node keeps them itself when another header was set, by now or by a
    // middleware that wraps writeHead()
    if (!response.hasHeader('Content-Type')) {
      response[REPLY_HEADERS] = {
        'content-type': defaultContentType,
        'content-length': contentLength,
      };
    }
    return response.end(payload);
  }

  // `StreamableFile` error handlers reply through a Fastify/Express-like `send()`
  private toStreamableHandlerResponse(
    response: NodeResponse,
  ): StreamableHandlerResponse {
    return {
      get destroyed() {
        return response.destroyed;
      },
      get headersSent() {
        return response.headersSent;
      },
      get statusCode() {
        return response.statusCode;
      },
      set statusCode(statusCode: number) {
        response.statusCode = statusCode;
      },
      send: (body: string) => {
        // Replaces the headers describing the file (its length, notably), and
        // goes through a res.send() a middleware wrapped, as with Express
        removeContentHeaders(response);
        // Typed as a string, but res.send() sends an object as JSON
        if (!isObject(body)) {
          response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
        response.send(body);
      },
      end: () => response.end(),
      // Ending would make a file that failed midway look complete
      destroy: (error?: Error) => response.destroy(error),
    };
  }

  /**
   * Runs the error handler of a StreamableFile whose stream failed after its
   * headers were applied, from an "error" listener, where nothing catches
   * what the handler throws. Its send() answers in plain text (see
   * toStreamableHandlerResponse()).
   */
  private handleStreamError(
    streamable: StreamableFile,
    err: Error,
    response: NodeResponse,
  ) {
    const onHandlerError = (handlerError: unknown) => {
      this.logger.error(handlerError);
      if (!response.writableEnded) {
        response.destroy();
      }
    };
    try {
      // Typed as returning nothing, but an async handler returns a promise
      const result: unknown = streamable.errorHandler(
        err,
        this.toStreamableHandlerResponse(response),
      );
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).then(undefined, onHandlerError);
      }
    } catch (handlerError) {
      onHandlerError(handlerError);
    }
  }

  private setHeaderIfNotExists(
    response: NodeResponse,
    name: string,
    value?: string | string[] | number,
  ) {
    if (value !== undefined && response.getHeader(name) === undefined) {
      const headerValue = Array.isArray(value) ? value.join(',') : value;
      response.setHeader(name, headerValue);
    }
  }

  private applyStreamHeaders(
    response: NodeResponse,
    streamable: StreamableFile,
  ) {
    const headers = streamable.getHeaders();
    this.setHeaderIfNotExists(response, 'Content-Type', headers.type);
    this.setHeaderIfNotExists(
      response,
      'Content-Disposition',
      headers.disposition,
    );
    // A "Transfer-Encoding" forbids a "Content-Length" (RFC 9112), as with the
    // other writers of the header (see endWithBody() and writeBody())
    if (!response.hasHeader('Transfer-Encoding')) {
      this.setHeaderIfNotExists(response, 'Content-Length', headers.length);
    }
  }
}

/**
 * Returns true when `err` is an "http-errors"-shaped error (the body parsers,
 * csrf, etc.), as the ExpressAdapter checks it.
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

/**
 * Returns the error a StreamableFile source can no longer be piped for. That
 * is the error it failed with, or for a source destroyed before it ended
 * without one (e.g. "fs.ReadStream#close()"), a premature close error like
 * the one `stream.finished()` reports.
 */
function getEarlyStreamError(stream: Readable): Error | undefined {
  if (stream.errored) {
    return stream.errored;
  }
  if (stream.destroyed && !stream.readableEnded) {
    return Object.assign(new Error('Premature close'), {
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
  }
  return undefined;
}

/**
 * Serves files for the routing path of the request only (see
 * `getRoutingPath()`), the path middleware mounted on a subdirectory is
 * matched against. A path that names a file only once serve-static has
 * normalized it (an empty or dot segment, an encoded "/", a backslash) is
 * passed on, so that it is not served past the middleware of the directory
 * it is in.
 */
function serveFiles(serve: ReturnType<typeof serveStatic>) {
  return (req: NodeRequest, res: NodeResponse, next: (err?: any) => void) => {
    const url = req.url!;
    let path: string;
    try {
      path = getRoutingPath(url);
    } catch {
      return next();
    }
    if (!isCanonicalFilePath(path)) {
      return next();
    }
    const query = url.indexOf('?');
    req.url = query === -1 ? path : path + url.slice(query);
    serve(req, res, (err?: any) => {
      req.url = url;
      next(err);
    });
  };
}

function isCanonicalFilePath(path: string): boolean {
  if (path.indexOf('\\') !== -1 || /%2f/i.test(path)) {
    return false;
  }
  const segments = path.split('/');
  // The first is before the leading "/", the last may be empty (a directory)
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i];
    if (
      (segment === '' && i < segments.length - 1) ||
      segment === '.' ||
      segment === '..'
    ) {
      return false;
    }
  }
  return true;
}
