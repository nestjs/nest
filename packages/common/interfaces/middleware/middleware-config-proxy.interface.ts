import { Type } from '../type.interface';
import { RouteInfo } from './middleware-configuration.interface';
import { MiddlewareConsumer } from './middleware-consumer.interface';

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
   * request asks for. With those other types, a route given without a
   * version, or with `version: VERSION_NEUTRAL` alone, is excluded for every
   * version; list the versions instead to narrow it (`[VERSION_NEUTRAL]`
   * only covers the requests that ask for no version).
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
   * @param {(string | Type | RouteInfo)[]} routes
   * @returns {MiddlewareConsumer}
   */
  forRoutes(...routes: (string | Type<any> | RouteInfo)[]): MiddlewareConsumer;
}
