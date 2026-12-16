import {
  HttpStatus,
  InternalServerErrorException,
  Logger,
  RequestMethod,
  StreamableFile,
  VERSION_NEUTRAL,
  VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import { VersionValue } from '@nestjs/common/interfaces';
import {
  CorsOptions,
  CorsOptionsDelegate,
} from '@nestjs/common/interfaces/external/cors-options.interface';
import { NestApplicationOptions } from '@nestjs/common/interfaces/nest-application-options.interface';
import {
  isFunction,
  isNil,
  isObject,
  isString,
  isUndefined,
  stripEndSlash,
} from '@nestjs/common/utils/shared.utils';
import { AbstractHttpAdapter } from '@nestjs/core/adapters/http-adapter';
import { RouterMethodFactory } from '@nestjs/core/helpers/router-method-factory';
import { LegacyRouteConverter } from '@nestjs/core/router/legacy-route-converter';
import * as cors from 'cors';
import * as express from 'express';
import type { Server } from 'http';
import * as http from 'http';
import * as https from 'https';
import { pathToRegexp } from 'path-to-regexp';
import { Duplex, Readable, Transform, Writable } from 'stream';
import { types } from 'util';
import { NestExpressBodyParserOptions } from '../interfaces/nest-express-body-parser-options.interface';
import { NestExpressBodyParserType } from '../interfaces/nest-express-body-parser.interface';
import { ServeStaticOptions } from '../interfaces/serve-static-options.interface';
import { getBodyParserOptions } from './utils/get-body-parser-options.util';
import { onResponseClose } from './utils/on-response-close.util';

type VersionedRoute = <
  TRequest extends Record<string, any> = any,
  TResponse = any,
>(
  req: TRequest,
  res: TResponse,
  next: () => void,
) => any;

/**
 * @publicApi
 */
export class ExpressAdapter extends AbstractHttpAdapter<
  http.Server | https.Server
> {
  private readonly routerMethodFactory = new RouterMethodFactory();
  private readonly logger = new Logger(ExpressAdapter.name);
  private readonly openConnections = new Set<Duplex>();
  private onRequestHook?: (
    req: express.Request,
    res: express.Response,
    done: () => void,
  ) => Promise<void> | void;
  private onResponseHook?: (
    req: express.Request,
    res: express.Response,
  ) => Promise<void> | void;

  constructor(instance?: any) {
    super(instance || express());
    this.instance!.use((req, res, next) => {
      if (this.onResponseHook) {
        res.on('finish', () => {
          void this.onResponseHook!.apply(this, [req, res]);
        });
      }

      if (this.onRequestHook) {
        void this.onRequestHook.apply(this, [req, res, next]);
      } else {
        next();
      }
    });
  }

  public setOnRequestHook(
    onRequestHook: (
      req: express.Request,
      res: express.Response,
      done: () => void,
    ) => Promise<void> | void,
  ) {
    this.onRequestHook = onRequestHook;
  }

  public setOnResponseHook(
    onResponseHook: (
      req: express.Request,
      res: express.Response,
    ) => Promise<void> | void,
  ) {
    this.onResponseHook = onResponseHook;
  }

  public reply(response: any, body: any, statusCode?: number) {
    if (statusCode) {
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
      // awaited) has already emitted its 'error' event.
      const { errored } = body.getStream();
      if (errored) {
        this.removeTrailerHeader(response);
        return body.errorHandler(errored, response);
      }
      this.applyStreamHeaders(response, body);
      if (
        response.req?.method === 'HEAD' ||
        response.getHeader('Content-Length') !== undefined ||
        // Node sends no body with these
        [204, 304].includes(response.statusCode) ||
        // HTTP/1.0 without "TE: chunked"
        response.useChunkedEncodingByDefault === false
      ) {
        this.removeTrailerHeader(response);
      }
      const stream = body.getStream();
      stream.once('error', err => {
        this.handleStreamError(body, err, response);
      });
      // pipe() leaves the source open when the client disconnects early,
      // also before reply() runs ("close" has already fired by then), or
      // while the response waits behind others pipelined on the connection
      onResponseClose(response, () => {
        if (!stream.readableEnded) {
          stream.destroy();
        }
      });
      // Node discards the body of a HEAD response without ever applying
      // backpressure, so piping would read the whole source. The response
      // ends once the source is readable instead, which still leaves an
      // error opening it (e.g. a missing file) to the error handler.
      if (response.req?.method === 'HEAD') {
        // Called from a stream listener, where nothing else would catch a
        // throw from committing the headers (e.g. an invalid status message)
        stream.once('readable', () => {
          try {
            response.end();
          } catch (err) {
            this.handleStreamError(body, err, response);
          }
        });
        return response.on('error', (err: Error) => body.errorLogger(err));
      }
      return this.toWritableChunks(stream)
        .pipe<Writable>(response)
        .on('error', (err: Error) => body.errorLogger(err));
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
      !responseContentType.startsWith('application/json') &&
      (body?.statusCode >= HttpStatus.BAD_REQUEST ||
        // A custom error body (e.g. "new HttpException({ ... }, 404)") need
        // not have a "statusCode" of its own
        (isObject(body) &&
          !isNil(statusCode) &&
          (statusCode as HttpStatus) >= HttpStatus.BAD_REQUEST))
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
    return response.render(view, isObject(options) ? { ...options } : options);
  }

  public redirect(response: any, statusCode: number, url: string) {
    return response.redirect(statusCode, url);
  }

  public setErrorHandler(handler: Function, prefix?: string) {
    return this.use(handler);
  }

  public setNotFoundHandler(handler: Function, prefix?: string) {
    return this.use(handler);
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

  public close() {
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
    if (options && options.prefix) {
      return this.use(options.prefix, express.static(path, options));
    }
    return this.use(express.static(path, options));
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
        if (
          this.instance.router?.strict &&
          convertedPath.length > 1 &&
          convertedPath.endsWith('/')
        ) {
          router.call(this.instance, stripEndSlash(convertedPath), callback);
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

    if (options?.forceCloseConnections) {
      this.trackOpenConnections();
    }
  }

  public registerParserMiddleware(prefix?: string, rawBody?: boolean) {
    const bodyParserJsonOptions = getBodyParserOptions(rawBody!);
    const bodyParserUrlencodedOptions = getBodyParserOptions(rawBody!, {
      extended: true,
    });

    const parserMiddleware = {
      jsonParser: express.json(bodyParserJsonOptions),
      urlencodedParser: express.urlencoded(bodyParserUrlencodedOptions),
    };
    Object.keys(parserMiddleware)
      .filter(parser => !this.isMiddlewareApplied(parser))
      .forEach(parserKey => this.use(parserMiddleware[parserKey]));
  }

  public useBodyParser<
    Options extends NestExpressBodyParserOptions = NestExpressBodyParserOptions,
  >(
    type: NestExpressBodyParserType,
    rawBody: boolean,
    options?: Omit<Options, 'verify'>,
  ): this {
    const parserOptions = getBodyParserOptions<Options>(rawBody, options);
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
        const acceptHeaderValue: string | undefined =
          req.headers?.[MEDIA_TYPE_HEADER] ||
          req.headers?.[MEDIA_TYPE_HEADER.toLowerCase()];

        const acceptHeaderVersionParameter = acceptHeaderValue
          ? acceptHeaderValue.split(';')[1]
          : undefined;

        // No version was supplied
        if (isUndefined(acceptHeaderVersionParameter)) {
          if (Array.isArray(version)) {
            if (version.includes(VERSION_NEUTRAL)) {
              return handler(req, res, next);
            }
          }
        } else {
          const headerVersion = acceptHeaderVersionParameter.split(
            versioningOptions.key,
          )[1];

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
    // The answer is not the file. res.send() also parses the Content-Type it
    // finds to add a charset, and throws on a malformed one (e.g. "image/").
    if (!response.headersSent) {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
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

  private applyStreamHeaders(response: any, streamable: StreamableFile) {
    const headers = streamable.getHeaders();

    this.setHeaderIfNotExists(response, 'Content-Type', headers.type);
    this.setHeaderIfNotExists(
      response,
      'Content-Disposition',
      headers.disposition,
    );
    this.setHeaderIfNotExists(response, 'Content-Length', headers.length);
  }
}

function isWritableChunk(chunk: unknown): chunk is string | Uint8Array {
  return typeof chunk === 'string' || types.isUint8Array(chunk);
}
