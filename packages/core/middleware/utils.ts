import {
  RequestMethod,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import { iterate } from 'iterare';
import { type Token, parse, pathToRegexp } from 'path-to-regexp';
import { uid } from 'uid';
import { InvalidMiddlewareConfigurationException } from '../errors/exceptions/invalid-middleware-configuration.exception.js';
import { describeEnhancer } from '../helpers/assert-enhancer.js';
import { ExcludeRouteMetadata } from '../router/interfaces/exclude-route-metadata.interface.js';
import { LegacyRouteConverter } from '../router/legacy-route-converter.js';
import {
  isRequestMethodAll,
  matchesExcludedPath,
  toExcludedPathMatcher,
} from '../router/utils/index.js';
import type { HttpServer, Type } from '@nestjs/common';
import {
  type RouteInfo,
  type RouteMatchingOptions,
  addLeadingSlash,
  isFunction,
  isString,
  isUndefined,
} from '@nestjs/common/internal';

/**
 * Compiles the given routes into exclusion matchers. Without
 * `matchingOptions`, paths match case-insensitively and ignoring a trailing
 * slash; pass the router's {@link RouteMatchingOptions} to match requests
 * exactly like the router does.
 */
export const mapToExcludeRoute = (
  routes: (string | RouteInfo)[],
  matchingOptions?: RouteMatchingOptions,
): ExcludeRouteMetadata[] => {
  return routes.map(route => {
    const originalPath = isString(route) ? route : route.path;
    const path = LegacyRouteConverter.tryConvert(originalPath);

    try {
      const excludedRoute: ExcludeRouteMetadata = {
        path,
        requestMethod: isString(route) ? RequestMethod.ALL : route.method,
        ...compileExcludedPath(path, matchingOptions),
      };
      if (matchingOptions && servesTrailingSlashByAnyRoute(matchingOptions)) {
        excludedRoute.exactPathRegex = compileExcludedPath(path, {
          ...matchingOptions,
          ignoreTrailingSlash: false,
        }).pathRegex;
      }
      if (!isString(route) && route.version) {
        excludedRoute.version = route.version;
      }
      return excludedRoute;
    } catch (e) {
      if (e instanceof TypeError) {
        LegacyRouteConverter.printError(originalPath);
      }
      throw e;
    }
  });
};

function compileExcludedPath(
  path: string,
  matchingOptions?: RouteMatchingOptions,
): Pick<ExcludeRouteMetadata, 'pathRegex' | 'paramLimit'> {
  // Routes are registered without a trailing slash, so "users/login/" must
  // match the requests the router serves with the "users/login" route
  const routePath =
    addLeadingSlash(path.length > 1 ? path.replace(/\/+$/, '') : path) || '/';
  if (!matchingOptions) {
    return { pathRegex: pathToRegexp(routePath).regexp };
  }
  // A case-insensitive router that still compares the text after a
  // parameter as written serves "/reports/7.PNG" with another route than
  // "reports/:id.png", so such a path only matches as it is written
  const sensitive =
    matchingOptions.caseSensitive ||
    (!!matchingOptions.caseSensitiveParamSuffix &&
      hasCasedTextAfterParam(parse(routePath).tokens));
  return toExcludedPathMatcher(
    pathToRegexp(routePath, {
      sensitive,
      trailing: matchingOptions.ignoreTrailingSlash,
    }),
    matchingOptions.maxParamLength,
  );
}

/**
 * Tells whether a parameter (or wildcard) of the path is followed by letters
 * in its segment, such as ".png" in ":id.png" or "-details" in ":id-details".
 */
function hasCasedTextAfterParam(tokens: Token[]): boolean {
  let isAfterParam = false;
  const hasCasedText = (token: Token): boolean => {
    if (token.type === 'group') {
      // The group is optional, so what follows it may also follow what
      // precedes it
      const wasAfterParam = isAfterParam;
      const isCased = token.tokens.some(hasCasedText);
      isAfterParam ||= wasAfterParam;
      return isCased;
    }
    if (token.type !== 'text') {
      isAfterParam = true;
      return false;
    }
    const [text, ...nextSegments] = token.value.split('/');
    const isCased = isAfterParam && text.toLowerCase() !== text.toUpperCase();
    if (nextSegments.length > 0) {
      isAfterParam = false;
    }
    return isCased;
  };
  return tokens.some(hasCasedText);
}

const EXACT_ROUTE_MATCHING: RouteMatchingOptions = {
  caseSensitive: true,
  ignoreTrailingSlash: false,
};

/**
 * Tells whether the router serves a path ending with "/" with the first
 * route that matches it, which may be another route than the one of the path
 * without the slash: "/x/" by "x/{*path}" rather than by "x" (Express, the
 * node adapter). A router that removes the slash before it looks for a route
 * (Fastify) always serves "/x/" with the "x" route.
 */
function servesTrailingSlashByAnyRoute(
  matchingOptions: RouteMatchingOptions,
): boolean {
  return (
    matchingOptions.ignoreTrailingSlash && !matchingOptions.removesTrailingSlash
  );
}

/**
 * Compiles the routes the application serves (see
 * `MiddlewareBuilder.getServedRoutes()`) that may serve a path ending with
 * "/" in place of the route of the path without it: those with a parameter
 * or a wildcard ("x/{*path}", "x/{:id}"). A route without them serves "/x/"
 * only along with "/x".
 */
function mapToServedRoutes(
  routes: RouteInfo[],
  matchingOptions: RouteMatchingOptions,
): ExcludeRouteMetadata[] {
  return routes
    .filter(route => !isStaticPath(route.path))
    .flatMap(route => {
      const path = LegacyRouteConverter.tryConvert(route.path, { logs: false });
      try {
        // Without the parameter limit: a route that may serve the path
        // makes its exclusion match less
        const { pathRegex } = compileExcludedPath(path, {
          ...matchingOptions,
          maxParamLength: undefined,
        });
        return [{ path, requestMethod: route.method, pathRegex }];
      } catch {
        // A path that the router reads in another way (Fastify syntax)
        return [];
      }
    });
}

/**
 * Removes the trailing slashes of a request path in linear time: the
 * `/\/+$/` regex is retried from every slash of the path, which takes
 * quadratic time on a long run of slashes that does not end it.
 */
export function stripEndSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47 /* / */) {
    end--;
  }
  return path.slice(0, end);
}

/**
 * A line terminator (LF, CR, U+2028 or U+2029) in a request path, as it is
 * or percent-encoded.
 */
export const LINE_TERMINATOR = /[\n\r\u2028\u2029]|%0[ad]|%e2%80%a[89]/i;

/**
 * U+0130 in a request path, as it is or percent-encoded: the one character
 * whose lower case ("i" followed by a combining dot) is longer than itself.
 */
const LENGTHENED_BY_LOWER_CASE = /\u0130|%c4%b0/i;

/**
 * Tells whether the router lower-cases the request path into a longer one.
 * A case-insensitive find-my-way (Fastify) looks for the static parts of a
 * route in the lower-cased path but takes the parameters from the path as
 * written (see `caseSensitiveParamSuffix`), and walks both with a single
 * index. After such a character the two are one position apart, so the
 * router misses the "/thumbnail" that follows the parameter in
 * "/files/%C4%B0/thumbnail" and serves that path with another route than
 * "files/:id/thumbnail" (a wildcard, for instance).
 */
export function isLengthenedByRouter(
  pathname: string,
  { caseSensitive, caseSensitiveParamSuffix }: Partial<RouteMatchingOptions>,
): boolean {
  return (
    caseSensitive === false &&
    !!caseSensitiveParamSuffix &&
    LENGTHENED_BY_LOWER_CASE.test(pathname)
  );
}

/**
 * Characters with a meaning in a route path (parameters, wildcards, groups),
 * and the "$" that marks an exact-match path.
 */
const ROUTE_PATTERN_CHARS = /[:*?+()[\]{}!\\$]/;

/**
 * Tells whether a route path matches no other path than itself.
 */
export function isStaticPath(path: string): boolean {
  return !ROUTE_PATTERN_CHARS.test(path);
}

export const filterMiddleware = <T extends Function | Type<any> = any>(
  middleware: T[],
  routes: RouteInfo[],
  httpAdapter: HttpServer,
  versioningOptions?: VersioningOptions,
  getServedRoutes?: () => RouteInfo[],
) => {
  // Excluded routes must match exactly the requests the router serves with
  // them, as the middleware is skipped for every request they match. When
  // the adapter does not tell how its router matches paths, they match
  // exactly, so that a more lenient router runs the middleware for the
  // variants of an excluded path rather than skipping it
  const matchingOptions =
    httpAdapter.getRouteMatchingOptions?.() ?? EXACT_ROUTE_MATCHING;
  const excludedRoutes = mapToExcludeRoute(routes, matchingOptions);
  let servedRoutes: ExcludeRouteMetadata[] | undefined;
  const getCompiledServedRoutes =
    getServedRoutes &&
    excludedRoutes.length > 0 &&
    servesTrailingSlashByAnyRoute(matchingOptions)
      ? () =>
          (servedRoutes ??= mapToServedRoutes(
            getServedRoutes(),
            matchingOptions,
          ))
      : undefined;
  return iterate([])
    .concat(middleware)
    .filter(isMiddlewareToApply)
    .map((item: T) =>
      mapToClass(
        item,
        excludedRoutes,
        httpAdapter,
        matchingOptions,
        versioningOptions,
        getCompiledServedRoutes,
      ),
    )
    .toArray();
};

/**
 * Decides what happens to one entry given to `apply()`. A class or function
 * is kept as the middleware to bind, and a falsy entry is skipped (as in
 * `isDev && DevMiddleware`). Every other value, such as an instance of a
 * middleware class or the `{ default: fn }` object an ES module gets when it
 * imports a CommonJS module, throws: skipping it would serve the routes it
 * was bound to without the middleware, without a word.
 */
const isMiddlewareToApply = (middleware: unknown): middleware is Function => {
  if (!middleware) {
    return false;
  }
  if (isFunction(middleware)) {
    return true;
  }
  throw new InvalidMiddlewareConfigurationException(
    `apply() got ${describeEnhancer(middleware)}, which is not a middleware class or function.`,
  );
};

export const mapToClass = <T extends Function | Type<any>>(
  middleware: T,
  excludedRoutes: ExcludeRouteMetadata[],
  httpAdapter: HttpServer,
  matchingOptions: RouteMatchingOptions | boolean = false,
  versioningOptions?: VersioningOptions,
  getServedRoutes?: () => ExcludeRouteMetadata[],
) => {
  if (isMiddlewareClass(middleware)) {
    if (excludedRoutes.length <= 0) {
      return middleware;
    }
    const runUnlessExcluded = (use: Function, params: unknown[]) => {
      const [req, _, next] = params as [Record<string, any>, any, Function];
      const isExcluded = isMiddlewareRouteExcluded(
        req,
        excludedRoutes,
        httpAdapter,
        matchingOptions,
        versioningOptions,
        getServedRoutes,
      );
      return isExcluded ? next() : use(...params);
    };
    const MiddlewareHost = class extends middleware {
      constructor(...args: any[]) {
        super(...args);
        if (Object.hasOwn(this, 'use') && isFunction(this.use)) {
          const use = this.use.bind(this);
          this.use = (...params: unknown[]) => runUnlessExcluded(use, params);
        }
      }

      use(...params: unknown[]) {
        return runUnlessExcluded(super.use.bind(this), params);
      }
    };
    // The metadata bound to the "use" method (e.g. its exception filters) is
    // read from the method of the instance, which is now the override
    copyMetadata(middleware.prototype.use, MiddlewareHost.prototype.use);
    return assignToken(MiddlewareHost, middleware.name);
  }
  return assignToken(
    class {
      use = (...params: unknown[]) => {
        const [req, _, next] = params as [Record<string, any>, any, Function];
        const isExcluded = isMiddlewareRouteExcluded(
          req,
          excludedRoutes,
          httpAdapter,
          matchingOptions,
          versioningOptions,
          getServedRoutes,
        );
        if (isExcluded) {
          return next();
        }
        return (middleware as Function)(...params);
      };
    },
  );
};

function copyMetadata(source: unknown, target: object) {
  if (!isFunction(source)) {
    return;
  }
  for (const key of Reflect.getMetadataKeys(source)) {
    Reflect.defineMetadata(key, Reflect.getMetadata(key, source), target);
  }
}

export function isMiddlewareClass(middleware: any): middleware is Type<any> {
  const middlewareStr = middleware.toString();
  if (middlewareStr.substring(0, 5) === 'class') {
    return true;
  }
  const middlewareArr = middlewareStr.split(' ');
  return (
    middlewareArr[0] === 'function' &&
    /[A-Z]/.test(middlewareArr[1]?.[0]) &&
    isFunction(middleware.prototype?.use)
  );
}

export function assignToken(metatype: Type<any>, token = uid(21)): Type<any> {
  Object.defineProperty(metatype, 'name', { value: token });
  return metatype;
}

/**
 * Tells whether the request is served by one of the excluded routes, so that
 * the middleware is skipped for it. `matchingOptions` tell how the router
 * matches paths (`true` and `false` stand for `ignoreTrailingSlash`), and
 * `getServedRoutes` returns the routes of the application that may serve a
 * path ending with "/" on a router that serves it with the first route that
 * matches it.
 */
export function isMiddlewareRouteExcluded(
  req: Record<string, any>,
  excludedRoutes: ExcludeRouteMetadata[],
  httpAdapter: HttpServer,
  matchingOptions: RouteMatchingOptions | boolean = false,
  versioningOptions?: VersioningOptions,
  getServedRoutes?: () => ExcludeRouteMetadata[],
): boolean {
  if (excludedRoutes.length <= 0) {
    return false;
  }
  const { ignoreTrailingSlash, removesTrailingSlash, useSemicolonDelimiter } =
    typeof matchingOptions === 'boolean'
      ? { ignoreTrailingSlash: matchingOptions }
      : matchingOptions;
  const reqMethod = httpAdapter.getRequestMethod!(req);
  const originalUrl = httpAdapter.getRequestUrl!(req);
  // Such request targets are routed by another path than the one matched
  // here: the routers end the path at "#" (Express then also reads "\" as
  // "/"), and route an absolute-form target by the path it contains. Clients
  // send neither to a server (only proxies get the absolute form), so the
  // middleware runs for them
  if (!originalUrl?.startsWith('/') || originalUrl.includes('#')) {
    return false;
  }
  // A router that ends the path at ";" as it does at "?" serves
  // "/users/42;/avatar" with "users/:id", so that request must not match an
  // exclusion of "users/:id/avatar"
  const queryParamsIndex = useSemicolonDelimiter
    ? originalUrl.search(/[?;]/)
    : originalUrl.indexOf('?');
  const pathname =
    queryParamsIndex >= 0
      ? originalUrl.slice(0, queryParamsIndex)
      : originalUrl;
  // A parameter matches a line terminator here, while find-my-way (Fastify,
  // the node adapter) matches a parameter next to text in its segment
  // ("reports/:id.pdf") with a RegExp whose "." matches none, and serves
  // "/reports/1%0A.pdf" with another route. No route path holds one, so the
  // middleware runs for such a path
  // A router may collapse an empty segment ("ignoreDuplicateSlashes" of
  // Fastify) and serve "/files//download" with "files/download", which
  // "files/*path/download" excludes, so the middleware runs for such a path,
  // as for the exclusions of the cross-origin protection (the trailing
  // slashes are checked below)
  if (
    LINE_TERMINATOR.test(pathname) ||
    stripEndSlashes(pathname).includes('//')
  ) {
    return false;
  }
  // The router may serve a path that it lower-cases into a longer one with
  // another route than the excluded one, so the middleware runs for such a
  // path as well
  if (
    typeof matchingOptions !== 'boolean' &&
    isLengthenedByRouter(pathname, matchingOptions)
  ) {
    return false;
  }

  // HEAD requests are served by GET handlers, so a GET exclusion covers them too
  const requestMethod = RequestMethod[reqMethod as keyof typeof RequestMethod];
  const isHeadRequest = requestMethod === RequestMethod.HEAD;
  const isRequestForRoute = (
    route: ExcludeRouteMetadata,
    path: string,
    pathRegex = route.pathRegex,
  ) =>
    (isRequestMethodAll(route.requestMethod) ||
      route.requestMethod === requestMethod ||
      (isHeadRequest && route.requestMethod === RequestMethod.GET)) &&
    matchesExcludedPath(route, path, pathRegex);
  const isVersionRequested = createRequestedVersionMatcher(
    req,
    versioningOptions,
  );
  const isExcluded = (path: string) =>
    excludedRoutes.some(
      route => isRequestForRoute(route, path) && isVersionRequested(route),
    );

  // A router that ignores a trailing slash serves "/x/" with the "/x" route,
  // which an exclusion that matches "/x/" may not cover (e.g. "x/{*path}"),
  // so the request is excluded only if its path without the slash is too
  if (ignoreTrailingSlash && pathname.length > 1 && pathname.endsWith('/')) {
    const pathWithoutSlash = stripEndSlashes(pathname);
    if (!isExcluded(pathname) || !isExcluded(pathWithoutSlash)) {
      return false;
    }
    // Express and the node adapter serve "/x/" with the first route that
    // matches it, which may be one that matches "/x/" itself ("x/{*path}",
    // "x/{:id}") rather than the "/x" route. When the application has such
    // a route, "/x/" is excluded only if an exclusion matches it without the
    // optional trailing slash too, as it then covers that route. The routes
    // are matched with the path as it is sent, while a router may decode it
    // first (the node adapter serves "/x/%70/" with "x/p/{*path}"), so a
    // path with a percent-encoded character may be served by any of them
    const isServedByAnotherRoute =
      !removesTrailingSlash &&
      !!getServedRoutes &&
      (pathname.includes('%') ||
        getServedRoutes().some(
          route =>
            isRequestForRoute(route, pathname) &&
            !isRequestForRoute(route, pathWithoutSlash),
        ));
    if (!isServedByAnotherRoute) {
      return true;
    }
    return excludedRoutes.some(
      route =>
        !!route.exactPathRegex &&
        isRequestForRoute(route, pathname, route.exactPathRegex) &&
        isVersionRequested(route),
    );
  }
  return isExcluded(pathname);
}

/**
 * Returns a function that tells whether the request asks for the version of
 * an excluded route. With header, media type and custom versioning, the
 * version is not part of the path, so an excluded route of a version covers
 * the requests for that version only. The versions of the request are read
 * as the version filters of the HTTP adapters read them, once, and only for
 * a route that has a version.
 *
 * A request that asks for several versions (custom versioning) may be served
 * by a route of any of them, so all of them must be versions of the excluded
 * route. A request whose versions cannot be read is not excluded, and an
 * excluded route that is only version-neutral covers every request, as the
 * router serves it for the versions no other route takes.
 */
export function createRequestedVersionMatcher(
  request: Record<string, any>,
  versioningOptions?: VersioningOptions,
): (route: ExcludeRouteMetadata) => boolean {
  let requestedVersions: string[] | null | undefined;
  return ({ version }) => {
    if (
      !version ||
      version === VERSION_NEUTRAL ||
      !versioningOptions ||
      versioningOptions.type === VersioningType.URI
    ) {
      return true;
    }
    if (requestedVersions === undefined) {
      requestedVersions = getRequestedVersions(request, versioningOptions);
    }
    if (!requestedVersions) {
      return false;
    }
    const versions: unknown[] = Array.isArray(version) ? version : [version];
    return requestedVersions.length > 0
      ? requestedVersions.every(requested => versions.includes(requested))
      : versions.includes(VERSION_NEUTRAL);
  };
}

/**
 * Returns the versions the request asks for (none when it asks for none), or
 * `null` when the custom extractor fails on it.
 */
function getRequestedVersions(
  request: Record<string, any>,
  versioningOptions: VersioningOptions,
): string[] | null {
  const headers = request.headers ?? {};
  let version: string | string[] | undefined;
  switch (versioningOptions.type) {
    case VersioningType.HEADER:
      version =
        headers[versioningOptions.header] ||
        headers[versioningOptions.header.toLowerCase()];
      break;
    case VersioningType.MEDIA_TYPE:
      version = getMediaTypeVersion(
        headers['Accept'] || headers['accept'],
        versioningOptions.key,
      );
      break;
    case VersioningType.CUSTOM:
      try {
        version = versioningOptions.extractor(request);
      } catch {
        // The router gets the same error
        return null;
      }
      break;
  }
  return isUndefined(version) ? [] : ([] as string[]).concat(version);
}

/**
 * Splits a header value at separators outside quoted strings in linear time.
 * Backslash-escaped characters inside quoted strings are treated as literals.
 */
const splitOutsideQuotes = (value: string, separator: ',' | ';'): string[] => {
  const parts: string[] = [];
  let start = 0;
  let isQuoted = false;
  const len = value.length;
  for (let index = 0; index < len; index++) {
    const character = value[index];
    if (isQuoted && character === '\\') {
      // A quoted-pair consumes the next character, including an escaped quote.
      index++;
    } else if (character === '"') {
      isQuoted = !isQuoted;
    } else if (character === separator && !isQuoted) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
};

/**
 * Returns the version carried by an `Accept` header for media type versioning,
 * e.g. `2` for `application/json;v=2` with the `v=` key. A copy of the
 * function the platform packages read it with, so the version the middleware
 * exclusions match is the version the router serves.
 *
 * The version parameter may follow other parameters and may belong to any
 * media range of a list (`text/html, application/json;v=2`); the first match
 * wins. Returns `undefined` when no parameter starts with the key.
 *
 * Quoted parameter values are unescaped, and separators inside them are ignored.
 * An unterminated quoted string runs to the end of the header value, so a
 * version that follows its opening quote is not read.
 */
function getMediaTypeVersion(
  acceptHeader: string | string[] | undefined,
  key: string,
): string | undefined {
  const mediaRanges = ([] as string[])
    .concat(acceptHeader ?? [])
    .flatMap(value => splitOutsideQuotes(value, ','));

  for (const mediaRange of mediaRanges) {
    const [, ...parameters] = splitOutsideQuotes(mediaRange, ';');
    for (const parameter of parameters) {
      const trimmedParameter = parameter.trim();
      if (trimmedParameter.startsWith(key)) {
        const version = trimmedParameter.slice(key.length);
        if (version.startsWith('"') && version.endsWith('"')) {
          return version.slice(1, -1).replace(/\\([\s\S])/g, '$1');
        }
        return version;
      }
    }
  }
  return undefined;
}
