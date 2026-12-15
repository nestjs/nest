import { Type } from '../type.interface.js';
import { RouteInfo } from './middleware-configuration.interface.js';
import { MiddlewareConsumer } from './middleware-consumer.interface.js';

/**
 * @publicApi
 */
export interface MiddlewareConfigProxy {
  /**
   * Routes to exclude from the current middleware.
   *
   * A route given with a `version` is only excluded for the requests for that
   * version: with URI versioning, through the version segment of its path,
   * and with header, media type or custom versioning, by the version the
   * request asks for. A route given without one is excluded for every
   * version with those other types. With URI versioning, it covers the
   * version-neutral route at its path and, with a `defaultVersion`, the
   * routes of the default version, as in `forRoutes()`; give it
   * `version: VERSION_NEUTRAL` to only exclude the version-neutral route.
   * With the other types, a route given with `version: VERSION_NEUTRAL`
   * alone is excluded for every version as well; list the versions instead
   * to narrow it.
   *
   * A path that starts with a parameter (`:lang/login`) is matched against
   * the whole path a request is served at, global prefix and version
   * segment included, so it may also cover routes under them; start the
   * path with static text, or give a version. A path that is only a
   * wildcard (`*path`, `{*path}`) is matched without the global prefix and
   * version, other paths are matched under them.
   *
   * Routes are matched against the request URL as received (`originalUrl`):
   * a rewrite of the URL before routing (`req.url` set by a middleware, or
   * Fastify's `rewriteUrl`) is not seen, so an application that rewrites it
   * should not rely on path exclusions.
   *
   * @param {(string | RouteInfo)[]} routes
   * @returns {MiddlewareConfigProxy}
   */
  exclude(...routes: (string | RouteInfo)[]): MiddlewareConfigProxy;

  /**
   * Attaches either routes or controllers to the current middleware.
   * If you pass a controller class, Nest will attach the current middleware to every path
   * defined within it.
   *
   * With routes excluded from the global prefix, a path is mounted on one
   * side of the prefix, and covers the routes on the other side only where
   * it matches their declared path: a path narrower than such a route
   * (`webhooks/stripe` for `webhooks/:provider`) does not reach it. Pass the
   * controller class, or a wildcard, to cover every route of a controller.
   *
   * @param {(string | Type | RouteInfo)[]} routes
   * @returns {MiddlewareConsumer}
   */
  forRoutes(...routes: (string | Type<any> | RouteInfo)[]): MiddlewareConsumer;
}
