import {
  BadRequestException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  type RequestMethod,
  StreamableFile,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import cors from 'cors';
import express from 'express';
import type { Server } from 'http';
import * as http from 'http';
import * as https from 'https';
import { isAnyArrayBuffer } from 'util/types';
import { pathToRegexp } from 'path-to-regexp';
import { Duplex, Readable, Transform, Writable } from 'stream';
import { types } from 'util';
import type { NestExpressApplication } from '../interfaces/nest-express-application.interface.js';
import {
  NestExpressBodyParserOptionsFor,
  NestExpressBodyParserType,
} from '../interfaces/nest-express-body-parser.interface.js';
import { ServeStaticOptions } from '../interfaces/serve-static-options.interface.js';
import { getBodyParserOptions } from './utils/get-body-parser-options.util.js';
import { getMediaTypeVersion } from './utils/get-media-type-version.util.js';
import { onResponseClose } from './utils/on-response-close.util.js';
import {
  type CorsOptions,
  type CorsOptionsDelegate,
  type RouteInfo,
  type VersionValue,
  addLeadingSlash,
  isFunction,
  isNil,
  isObject,
  isString,
  isUndefined,
  stripEndSlash,
} from '@nestjs/common/internal';
import type { NestApplicationOptions } from '@nestjs/common';
import { AbstractHttpAdapter } from '@nestjs/core';
import {
  RouterMethodFactory,
  LegacyRouteConverter,
} from '@nestjs/core/internal';

type VersionedRoute = <
  TRequest extends Record<string, any> = any,
  TResponse = any,
>(
  req: TRequest,
  res: TResponse,
  next: () => void,
) => any;

// Set to `true` on the HTTP server once the application shuts down: from then
// on, responses close their connection
const SHUTTING_DOWN = Symbol('nestjs.express.shuttingDown');

const CONTENT_HEADERS = [
  'Content-Type',
  'Content-Length',
  'Content-Disposition',
  'Content-Encoding',
  'Content-Language',
  'Content-Range',
];

const STREAM_ERROR_CONTENT_TYPE = 'text/plain; charset=utf-8';

// Covers "application/json" and the "+json" structured syntax suffix (RFC 6839),
// e.g. "application/problem+json", with or without parameters.
function isJsonContentType(contentType: string): boolean {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return (
    mediaType.startsWith('application/json') || mediaType.endsWith('+json')
  );
}

/**
 * @publicApi
 */
export class ExpressAdapter extends AbstractHttpAdapter<
  http.Server | https.Server
> {
  declare protected readonly __nestApplicationType: NestExpressApplication;
  private readonly routerMethodFactory = new RouterMethodFactory();
  private readonly logger = new Logger(ExpressAdapter.name);
  private readonly openConnections = new Set<Duplex>();
  private readonly registeredPrefixes = new Set<string>();
  private isShuttingDown = false;
  private return503OnClosing = false;
  private onRequestHook?: (
    req: express.Request,
    res: express.Response,
    done: (err?: Error) => void,
  ) => Promise<void> | void;
  private onResponseHook?: (
    req: express.Request,
    res: express.Response,
  ) => Promise<void> | void;

  constructor(instance?: any) {
    super(instance || express());
    this.instance!.use((req, res, next) => {
      if (this.onResponseHook) {
        res.on('finish', async () => {
          try {
            await this.onResponseHook!.apply(this, [req, res]);
          } catch (err) {
            this.logger.error(err);
          }
        });
      }

      if (this.onRequestHook) {
        this.runRequestHook(req, res, next);
      } else {
        next();
      }
    });
  }

  private runRequestHook(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void {
    let completed = false;
    const doneOnce = (err?: unknown) => {
      if (completed) {
        if (err) {
          this.logger.error(err);
        }
        return;
      }
      completed = true;
      next(err);
    };

    try {
      // Not returned to Express: rejections share the once-guard with done()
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

  /**
   * Registers a request hook. Call `done()` to continue processing the request;
   * resolving the returned promise does not continue it. Only the first
   * completion is forwarded to Express. Errors after `done()` are logged
   * without advancing the request again.
   */
  public setOnRequestHook(
    onRequestHook: (
      req: express.Request,
      res: express.Response,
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
      req: express.Request,
      res: express.Response,
    ) => Promise<void> | void,
  ) {
    this.onResponseHook = onResponseHook;
  }

  public reply(response: any, body: any, statusCode?: number) {
    if (!isNil(statusCode)) {
      response.status(statusCode);
    }
    if (!(body instanceof StreamableFile)) {
      this.removeTrailerHeader(response);
    }
    if (isNil(body)) {
      return response.send();
    }
    if (body instanceof StreamableFile) {
      // A stream that failed before the reply (e.g. while an interceptor
      // awaited) has already emitted its 'error' event, and one destroyed
      // without an error emits nothing more, so piping either of them would
      // never end the response.
      const earlyError = getEarlyStreamError(body.getStream());
      if (earlyError) {
        this.prepareStreamErrorResponse(response);
        this.removeTrailerHeader(response);
        return body.errorHandler(earlyError, response);
      }
      // No body for a 204, 205 or 304 (RFC 9110): res.send() strips it and
      // the headers describing it, as for any other body
      if ([204, 205, 304].includes(response.statusCode)) {
        body.getStream().destroy();
        this.removeTrailerHeader(response);
        return response.send();
      }
      this.applyStreamHeaders(response, body);
      if (
        response.req?.method === 'HEAD' ||
        response.getHeader('Content-Length') !== undefined ||
        // HTTP/1.0 without "TE: chunked"
        response.useChunkedEncodingByDefault === false
      ) {
        this.removeTrailerHeader(response);
      }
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
      // pipe() leaves the source open when the client disconnects early,
      // also before reply() runs ("close" has already fired by then), or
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
      return this.toWritableChunks(stream)
        .pipe<Writable>(response)
        .on('error', (err: Error) => body.errorLogger(err));
    }
    if (isAnyArrayBuffer(body)) {
      // Not a view, so express would serialize it to `{}` and lose its bytes
      body = Buffer.from(body);
    }
    if (ArrayBuffer.isView(body)) {
      // Binary payloads (Buffer, Uint8Array, ...) are objects, so `response.json()`
      // would run them through `JSON.stringify` and serve a Buffer as
      // `{"type":"Buffer","data":[...]}` with an `application/json` content type.
      // Express copies other views element by element, which empties a `DataView`
      // and truncates a `Uint16Array`, so it gets a Buffer over the same bytes.
      return response.send(
        Buffer.from(body.buffer, body.byteOffset, body.byteLength),
      );
    }
    // response.json() serializes the enumerable properties of an Error, e.g.
    // the request config of an HTTP client error.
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
          !isNil(statusCode) &&
          statusCode >= HttpStatus.BAD_REQUEST))
    ) {
      this.logger.warn(
        "Content-Type doesn't match Reply body, you might need a custom ExceptionFilter for non-JSON responses",
      );
      response.setHeader('Content-Type', 'application/json');
    }
    return isObject(body) ? response.json(body) : response.send(String(body));
  }

  public status(response: any, statusCode: number) {
    return response.status(statusCode);
  }

  public end(response: any, message?: string) {
    return response.end(message);
  }

  public render(response: any, view: string, options: any) {
    // res.render() assigns "_locals" (the res.locals of this request) to the
    // object it is given. Here that is the value the handler returned, which
    // may outlive the request (e.g. a cached view model). The view gets the
    // same variables from a copy, as app.render() spreads them anyway.
    //
    // Express' default callback sends the html on a later tick, after the
    // router's error handling has returned, so a throw from res.send() (e.g.
    // a response already answered) would go unhandled. Both kinds of error
    // go to the next error handler instead, as Express does for a view error.
    return response.render(
      view,
      isObject(options) ? { ...options } : options,
      (err: Error | null, html?: string) => {
        if (err) {
          return response.req.next(err);
        }
        try {
          response.send(html);
        } catch (sendError) {
          response.req.next(sendError);
        }
      },
    );
  }

  public redirect(response: any, statusCode: number, url: string) {
    return response.redirect(statusCode, url);
  }

  public setErrorHandler(handler: Function, prefix?: string) {
    const normalizedPrefix = this.normalizePrefix(prefix);
    if (normalizedPrefix) {
      const router = express.Router();
      router.use(handler as any);
      this.use(normalizedPrefix, router);
    }
    // Always mount the error handler at the root as well, so routes living
    // outside the global prefix (e.g. "setGlobalPrefix" exclusions or
    // root-mounted routes) still pass through the exception layer.
    return this.use(handler);
  }

  public setNotFoundHandler(
    handler: Function,
    prefix?: string,
    excludedRoutes?: RouteInfo[],
  ) {
    const normalizedPrefix = this.normalizePrefix(prefix);
    if (normalizedPrefix) {
      this.registeredPrefixes.add(normalizedPrefix);
      const router = express.Router();
      router.all('*path', handler as any);
      this.use(normalizedPrefix, router);
      // Excluded routes live at the root, out of the prefix router's reach.
      // Mount the handler on each exact path, for every method, so a method
      // miss there (`POST /hello` with only `GET /hello`) still reaches the
      // exception layer. Not `use(path, router)`: a subtree mount would claim
      // a raw `/hello/live` added after `init()`; a wildcard exclusion covers
      // its subtree through its own pattern.
      for (const route of excludedRoutes ?? []) {
        this.instance.all(addLeadingSlash(route.path), handler as any);
      }
      return;
    }
    return this.use(
      (
        req: express.Request,
        res: express.Response,
        next: express.NextFunction,
      ) => {
        // When multiple apps share this adapter, a non-prefixed app's 404
        // handler may be registered before a prefixed app's routes. Skip
        // requests whose path belongs to another app's prefix so they can
        // reach the correct route handlers further in the stack.
        const path = req.originalUrl.split(/[?#]/)[0];
        for (const registeredPrefix of this.registeredPrefixes) {
          // Match on full path segments only, so a prefix of "/api" does not
          // swallow unrelated paths such as "/apiary".
          if (
            path === registeredPrefix ||
            path.startsWith(`${registeredPrefix}/`)
          ) {
            return next();
          }
        }
        return (handler as any)(req, res, next);
      },
    );
  }

  public isHeadersSent(response: any): boolean {
    return response.headersSent;
  }

  public getHeader(response: any, name: string) {
    return response.get(name);
  }

  public setHeader(response: any, name: string, value: string) {
    return response.set(name, value);
  }

  public appendHeader(response: any, name: string, value: string) {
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

  public listen(port: string | number, callback?: () => void): Server;
  public listen(
    port: string | number,
    hostname: string,
    callback?: () => void,
  ): Server;
  public listen(port: any, ...args: any[]): Server {
    return this.httpServer.listen(port, ...args);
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

  public set(...args: any[]) {
    return this.instance.set(...args);
  }

  public enable(...args: any[]) {
    return this.instance.enable(...args);
  }

  public disable(...args: any[]) {
    return this.instance.disable(...args);
  }

  public engine(...args: any[]) {
    return this.instance.engine(...args);
  }

  public useStaticAssets(path: string, options: ServeStaticOptions) {
    if (isFunction(options?.setHeaders)) {
      options = { ...options, setHeaders: this.guardSetHeaders(options) };
    }
    const serve = serveFiles(express.static(path, options));
    if (options && options.prefix) {
      return this.use(options.prefix, serve);
    }
    return this.use(serve);
  }

  public setBaseViewsDir(path: string | string[]) {
    return this.set('views', path);
  }

  public setViewEngine(engine: string) {
    return this.set('view engine', engine);
  }

  public getRequestHostname(request: any): string {
    return request.hostname;
  }

  public getRequestMethod(request: any): string {
    return request.method;
  }

  public getRequestUrl(request: any): string {
    return request.originalUrl;
  }

  public enableCors(options: CorsOptions | CorsOptionsDelegate<any>) {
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

  public createMiddlewareFactory(
    requestMethod: RequestMethod,
  ): (path: string, callback: Function) => any {
    return (path: string, callback: Function) => {
      try {
        // The core marks an exact-match path with a trailing "$" (e.g. "/api$").
        // Express 5 reads "$" literally and "use()" matches by prefix, so strip
        // the marker and register the path as an exact "all()" route instead.
        const isExactPath = path.endsWith('$');
        const convertedPath = LegacyRouteConverter.tryConvert(
          isExactPath ? path.slice(0, -1) : path,
        );
        let router = this.routerMethodFactory.get(this.instance, requestMethod);
        if (isExactPath && router === this.instance.use) {
          router = this.instance.all;
        }
        // Express routes are not strict by default, so "/api" also matches
        // "/api/", which the wildcard path registered next to it may match too
        // ("/api/{*path}" does, "/api/*path" does not). The core runs the
        // middleware for the first of its paths that matches a request only.
        // With "strict routing", the router serves a route the core passes
        // with a trailing slash (the root route of a controller, "/users/")
        // without it ("/users"), so the path is registered without it too.
        // The reverse holds for an exact-match path: a strict "/api" leaves
        // "/api/" uncovered, yet a route with an optional last segment
        // ("/api/{*path}") answers there, so "/api/" is registered as well.
        if (this.instance.router?.strict && convertedPath.length > 1) {
          if (convertedPath.endsWith('/')) {
            router.call(this.instance, stripEndSlash(convertedPath), callback);
          } else if (isExactPath) {
            router.call(this.instance, `${convertedPath}/`, callback);
          }
        }
        return router.call(this.instance, convertedPath, callback);
      } catch (e) {
        if (e instanceof TypeError) {
          LegacyRouteConverter.printError(path);
        }
        throw e;
      }
    };
  }

  public initHttpServer(options: NestApplicationOptions) {
    const isHttpsEnabled = options && options.httpsOptions;
    if (isHttpsEnabled) {
      this.httpServer = https.createServer(
        options.httpsOptions!,
        this.getInstance(),
      );
    } else {
      this.httpServer = http.createServer(this.getInstance());
    }
    this.return503OnClosing = !!options?.return503OnClosing;
    this.closeConnectionsOnShutdown();

    if (options?.return503OnClosing) {
      this.instance.use((req: any, res: any, next: any) => {
        if (this.isShuttingDown) {
          res.set('Connection', 'close');
          res.status(503).send('Service Unavailable');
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
    const bodyParserJsonOptions = getBodyParserOptions('json', rawBody!);
    const bodyParserUrlencodedOptions = getBodyParserOptions(
      'urlencoded',
      rawBody!,
      { extended: true },
    );

    const parserMiddleware = {
      jsonParser: express.json(bodyParserJsonOptions),
      urlencodedParser: express.urlencoded(bodyParserUrlencodedOptions),
    };
    Object.keys(parserMiddleware)
      .filter(parser => !this.isMiddlewareApplied(parser))
      .forEach(parserKey => this.use(parserMiddleware[parserKey]));
  }

  public useBodyParser<ParserType extends NestExpressBodyParserType>(
    type: ParserType,
    rawBody: boolean,
    options?: NestExpressBodyParserOptionsFor<ParserType>,
  ): this {
    const parserOptions = getBodyParserOptions(type, rawBody, options);
    const parser = express[type](parserOptions);

    this.use(parser);

    return this;
  }

  public setLocal(key: string, value: any) {
    this.instance.locals[key] = value;
    return this;
  }

  public getType(): string {
    return 'express';
  }

  public isRouteOrderSensitive(): boolean {
    return true;
  }

  // The return type is spelled out (rather than "RouteMatchingOptions") so
  // that the declarations still compile against an older "@nestjs/common"
  public getRouteMatchingOptions(): {
    caseSensitive: boolean;
    ignoreTrailingSlash: boolean;
  } {
    // Routes are registered on the application router, which takes the
    // "case sensitive routing" and "strict routing" settings in effect when
    // it is created and ignores later changes
    const router = this.getInstance().router;
    return {
      caseSensitive: !!router?.caseSensitive,
      ignoreTrailingSlash: !router?.strict,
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
      const handlerForNoVersioning: VersionedRoute = (req, res, next) =>
        handler(req, res, next);

      return handlerForNoVersioning;
    }

    // Custom Extractor Versioning Handler
    if (versioningOptions.type === VersioningType.CUSTOM) {
      const handlerForCustomVersioning: VersionedRoute = (req, res, next) => {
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
          // Known bug here - if there are multiple versions supported across separate
          // handlers/controllers, we can't select the highest matching handler.
          // Since this code is evaluated per-handler, then we can't see if the highest
          // specified version exists in a different handler.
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

      return handlerForCustomVersioning;
    }

    // Media Type (Accept Header) Versioning Handler
    if (versioningOptions.type === VersioningType.MEDIA_TYPE) {
      const handlerForMediaTypeVersioning: VersionedRoute = (
        req,
        res,
        next,
      ) => {
        const MEDIA_TYPE_HEADER = 'Accept';
        const acceptHeaderValue: string | string[] | undefined =
          req.headers?.[MEDIA_TYPE_HEADER] ||
          req.headers?.[MEDIA_TYPE_HEADER.toLowerCase()];

        const headerVersion = getMediaTypeVersion(
          acceptHeaderValue,
          versioningOptions.key,
        );

        // No version was supplied
        if (isUndefined(headerVersion)) {
          if (Array.isArray(version)) {
            if (version.includes(VERSION_NEUTRAL)) {
              return handler(req, res, next);
            }
          }
        } else {
          if (Array.isArray(version)) {
            if (version.includes(headerVersion)) {
              return handler(req, res, next);
            }
          } else if (isString(version)) {
            if (version === headerVersion) {
              return handler(req, res, next);
            }
          }
        }

        return callNextHandler(req, res, next);
      };

      return handlerForMediaTypeVersioning;
    }

    // Header Versioning Handler
    if (versioningOptions.type === VersioningType.HEADER) {
      const handlerForHeaderVersioning: VersionedRoute = (req, res, next) => {
        const customHeaderVersionParameter: string | undefined =
          req.headers?.[versioningOptions.header] ||
          req.headers?.[versioningOptions.header.toLowerCase()];

        // No version was supplied
        if (isUndefined(customHeaderVersionParameter)) {
          if (Array.isArray(version)) {
            if (version.includes(VERSION_NEUTRAL)) {
              return handler(req, res, next);
            }
          }
        } else {
          if (Array.isArray(version)) {
            if (version.includes(customHeaderVersionParameter)) {
              return handler(req, res, next);
            }
          } else if (isString(version)) {
            if (version === customHeaderVersionParameter) {
              return handler(req, res, next);
            }
          }
        }

        return callNextHandler(req, res, next);
      };

      return handlerForHeaderVersioning;
    }

    throw new Error('Unsupported versioning options');
  }

  public mapException(error: unknown): unknown {
    switch (true) {
      // SyntaxError is thrown by Express body-parser when given invalid JSON (#422, #430)
      // URIError is thrown by Express when given a path parameter with an invalid percentage
      // encoding, e.g. '%FF' (#8915)
      // Both set a 400 status. One without it comes from server code (e.g. a view, or a
      // middleware passed to "app.use()"), and its message may hold internal details (a
      // template engine adds the path and lines of the view). It stays unmapped, so the
      // built-in filter answers it with a generic 500 and logs it.
      case (error instanceof SyntaxError || error instanceof URIError) &&
        (error as { status?: unknown }).status === HttpStatus.BAD_REQUEST:
        return new BadRequestException(error.message, { cause: error });
      // http-errors (used by body-parser, Express itself, etc.) carry a numeric statusCode
      // and an expose flag. Without this case, errors like PayloadTooLargeError reach custom
      // exception filters as a raw http-errors instance rather than an HttpException, so a
      // @Catch(HttpException) filter never runs and a catch-all filter reports 500 (#18213).
      // A 5xx one (e.g. EACCES from "send") is a server fault: it stays unmapped,
      // so the built-in filter still logs it, as it does on Fastify.
      case isHttpError(error) && error.statusCode < 500:
        return new HttpException(
          // An error that must not reach the client only gets a status text,
          // like the built-in exception filter answers it
          error.expose === false
            ? (http.STATUS_CODES[error.statusCode] ?? 'Internal server error')
            : error.message,
          error.statusCode,
          { cause: error },
        );
      default:
        return error;
    }
  }

  private normalizePrefix(prefix?: string): string {
    return stripEndSlash(addLeadingSlash(prefix));
  }

  // From now on, responses close their connection (see
  // closeConnectionsOnShutdown()), unless return503OnClosing is to answer the
  // requests that reuse it
  private markShuttingDown() {
    this.isShuttingDown = true;
    if (this.httpServer && !this.return503OnClosing) {
      (this.httpServer as any)[SHUTTING_DOWN] = true;
    }
  }

  // Once the application shuts down, responses go out with `Connection: close`:
  // a kept-alive connection would otherwise idle until `keepAliveTimeout`,
  // which closing the server waits for, and the client would reuse a
  // connection about to be closed. Every response passes through writeHead()
  // (end() and write() call it), so the requests in flight are covered too.
  private closeConnectionsOnShutdown() {
    const response = this.instance.response;
    const writeHead = response.writeHead;
    response.writeHead = function (this: http.ServerResponse, ...args: any[]) {
      if ((this.socket as any)?.server?.[SHUTTING_DOWN]) {
        this.shouldKeepAlive = false;
      }
      return writeHead.apply(this, args);
    };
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

  private isMiddlewareApplied(name: string): boolean {
    const app = this.getInstance();
    return (
      !!app.router &&
      !!app.router.stack &&
      isFunction(app.router.stack.filter) &&
      app.router.stack.some(
        (layer: any) => layer && layer.handle && layer.handle.name === name,
      )
    );
  }

  private setHeaderIfNotExists(
    response: any,
    name: string,
    value?: string | string[] | number,
  ) {
    if (value !== undefined && response.getHeader(name) === undefined) {
      const headerValue = Array.isArray(value) ? value.join(',') : value;
      response.setHeader(name, headerValue);
    }
  }

  /**
   * Runs the error handler of a StreamableFile whose stream failed after its
   * headers were applied, from an "error" listener, where nothing catches
   * what the handler throws.
   */
  private handleStreamError(
    streamable: StreamableFile,
    err: Error,
    response: any,
  ) {
    if (!response.headersSent) {
      this.prepareStreamErrorResponse(response);
      this.removeTrailerHeader(response);
    }
    const onHandlerError = (handlerError: unknown) => {
      this.logger.error(handlerError);
      if (!response.writableEnded) {
        response.destroy();
      }
    };
    try {
      // Typed as returning nothing, but an async handler returns a promise
      const result: unknown = streamable.errorHandler(err, response);
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).then(undefined, onHandlerError);
      }
    } catch (handlerError) {
      onHandlerError(handlerError);
    }
  }

  /**
   * response.write() throws for a chunk that is neither a string nor bytes,
   * inside the "data" listener of pipe(), where nothing catches it. A source
   * in object mode (e.g. "Readable.from()" over values) is checked as it is
   * read instead, and fails like any other stream on such a chunk.
   */
  private toWritableChunks(stream: Readable): Readable {
    if (!stream.readableObjectMode) {
      return stream;
    }
    // Passes the chunks on as they are (an empty string, too, which sends
    // the headers early), one at a time, so that it does not read ahead of
    // the response
    const checked = new Transform({
      objectMode: true,
      highWaterMark: 1,
      transform(chunk, _encoding, callback) {
        callback(null, isWritableChunk(chunk) ? chunk : undefined);
      },
    });
    // Registered before pipe(), so the source fails as it emits the chunk,
    // before it can end. Its error handler then answers the request, or
    // aborts a response that has started, as for a file that fails midway.
    stream.on('data', chunk => {
      if (!isWritableChunk(chunk)) {
        checked.destroy();
        stream.destroy(
          new TypeError(
            `A StreamableFile can only send string and Uint8Array chunks, received ${typeof chunk}`,
          ),
        );
      }
    });
    return stream.pipe(checked);
  }

  /**
   * Node sends a "Trailer" header only with a chunked body, and throws when it
   * commits the headers of any other response (e.g. an error reply on a route
   * that declares trailers, or a HEAD response). Of the responses sent here,
   * only a stream piped without a length is chunked.
   */
  private removeTrailerHeader(response: any) {
    if (
      !response.headersSent &&
      isFunction(response.removeHeader) &&
      response.getHeader('Trailer') !== undefined
    ) {
      response.removeHeader('Trailer');
    }
  }

  /**
   * The answer to a stream that failed is not the file, so the headers that
   * describe it are removed. Its error handler answers in plain text rather than
   * in the HTML res.send() defaults to, as the text may hold the message of the
   * error, unless it sets another type or answers with JSON.
   */
  private prepareStreamErrorResponse(response: any) {
    if (response.headersSent) {
      return;
    }
    if (isFunction(response.removeHeader)) {
      CONTENT_HEADERS.forEach(name => response.removeHeader(name));
    }
    response.setHeader('Content-Type', STREAM_ERROR_CONTENT_TYPE);

    const { json } = response;
    if (!isFunction(json)) {
      return;
    }
    // Also called by res.send() for an object. It keeps a type that is set.
    response.json = function (this: any, ...args: unknown[]) {
      if (response.getHeader('Content-Type') === STREAM_ERROR_CONTENT_TYPE) {
        response.removeHeader('Content-Type');
      }
      return json.apply(this, args);
    };
  }

  private applyStreamHeaders(response: any, streamable: StreamableFile) {
    const headers = streamable.getHeaders();

    this.setHeaderIfNotExists(response, 'Content-Type', headers.type);
    this.setHeaderIfNotExists(
      response,
      'Content-Disposition',
      headers.disposition,
    );
    // A "Transfer-Encoding" forbids a "Content-Length" (RFC 9112)
    if (response.getHeader('Transfer-Encoding') === undefined) {
      this.setHeaderIfNotExists(response, 'Content-Length', headers.length);
    }
  }
}

function isWritableChunk(chunk: unknown): chunk is string | Uint8Array {
  return typeof chunk === 'string' || types.isUint8Array(chunk);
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

/**
 * Serves files only for a path that names them the way the router matched it
 * against `app.use()` mounts: as sent, without decoding it. A path that names
 * a file only once serve-static has decoded and normalized it (an empty or
 * dot segment, an encoded "/" or "\", a backslash, or an encoded letter,
 * digit or "-._~", which no client needs to encode) is passed on, so that it
 * is not served past the middleware of the directory it is in.
 */
function serveFiles(serve: express.RequestHandler): express.RequestHandler {
  return (req, res, next) => {
    if (!isCanonicalFilePath(getPathname(req.url))) {
      return next();
    }
    return serve(req, res, next);
  };
}

function getPathname(url: string): string {
  let start = 0;
  if (url.charCodeAt(0) !== 47 /* / */) {
    // Absolute-form target, "scheme://authority/path"
    const schemeEnd = url.indexOf('://');
    start = schemeEnd === -1 ? 0 : url.indexOf('/', schemeEnd + 3);
    if (start === -1) {
      return '/';
    }
  }
  const query = url.indexOf('?', start);
  return url.slice(start, query === -1 ? undefined : query);
}

function isCanonicalFilePath(path: string): boolean {
  if (path.indexOf('\\') !== -1) {
    return false;
  }
  for (let i = path.indexOf('%'); i !== -1; i = path.indexOf('%', i + 1)) {
    const hex = path.slice(i + 1, i + 3);
    if (!/^[0-9a-f]{2}$/i.test(hex)) {
      continue;
    }
    const code = parseInt(hex, 16);
    if (code === 0x2f || code === 0x5c || isUnreservedCharCode(code)) {
      return false;
    }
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

function isUnreservedCharCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x5f || // _
    code === 0x7e // ~
  );
}
