import type { HttpServer } from '../http/http-server.interface.js';

export type ContextType = 'http' | 'ws' | 'rpc';

type AnyHttpAdapterTypes = {
  request: any;
  response: any;
};

type IsAny<T> = 0 extends 1 & T ? true : false;
type IsUnion<T, U = T> = T extends U ? ([U] extends [T] ? false : true) : never;

/**
 * Extracts the request and response types exposed by an HTTP adapter.
 *
 * Broad, missing, and union adapter types intentionally resolve to `any`, so
 * applications that use more than one adapter retain the existing defaults.
 *
 * @publicApi
 */
export type HttpTypesOf<TAdapter> =
  IsAny<TAdapter> extends true
    ? AnyHttpAdapterTypes
    : [TAdapter] extends [never]
      ? AnyHttpAdapterTypes
      : true extends IsUnion<TAdapter>
        ? AnyHttpAdapterTypes
        : TAdapter extends {
              readonly __httpAdapterTypes: {
                request: infer TRequest;
                response: infer TResponse;
              };
            }
          ? { request: TRequest; response: TResponse }
          : TAdapter extends HttpServer<infer TRequest, infer TResponse>
            ? { request: TRequest; response: TResponse }
            : AnyHttpAdapterTypes;

/**
 * Program-wide defaults for {@link HttpArgumentsHost}.
 *
 * Applications with one HTTP adapter can augment this interface with
 * `HttpTypesOf<typeof adapter>`. Leave it unaugmented in applications that use
 * multiple adapters; request and response accessors will continue to return
 * `any`. Explicit accessor type arguments always take precedence.
 *
 * Registering defaults makes previously implicit request/response values
 * concrete. Request mutations may therefore require augmenting the underlying
 * request type, and generic methods that return an accessor result may need to
 * keep passing their own explicit type argument.
 *
 * @publicApi
 */
export interface HttpAdapterTypes {}

type RegisteredRequest = HttpAdapterTypes extends { request: infer TRequest }
  ? TRequest
  : any;
type RegisteredResponse = HttpAdapterTypes extends {
  response: infer TResponse;
}
  ? TResponse
  : any;
type RequestFrom<TAdapter> = [TAdapter] extends [never]
  ? RegisteredRequest
  : HttpTypesOf<TAdapter>['request'];
type ResponseFrom<TAdapter> = [TAdapter] extends [never]
  ? RegisteredResponse
  : HttpTypesOf<TAdapter>['response'];

/**
 * Methods to obtain request and response objects.
 *
 * @publicApi
 */
export interface HttpArgumentsHost<TAdapter = never> {
  /**
   * Returns the in-flight `request` object.
   */
  getRequest<T = RequestFrom<TAdapter>>(): T;
  /**
   * Returns the in-flight `response` object.
   */
  getResponse<T = ResponseFrom<TAdapter>>(): T;
  getNext<T = any>(): T;
}

/**
 * Methods to obtain WebSocket data and client objects.
 *
 * @publicApi
 */
export interface WsArgumentsHost {
  /**
   * Returns the data object.
   */
  getData<T = any>(): T;
  /**
   * Returns the client object.
   */
  getClient<T = any>(): T;
  /**
   * Returns the pattern for the event
   */
  getPattern(): string;
}

/**
 * Methods to obtain RPC data object.
 *
 * @publicApi
 */
export interface RpcArgumentsHost {
  /**
   * Returns the data object.
   */
  getData<T = any>(): T;

  /**
   * Returns the context object.
   */
  getContext<T = any>(): T;
}

/**
 * Provides methods for retrieving the arguments being passed to a handler.
 * Allows choosing the appropriate execution context (e.g., Http, RPC, or
 * WebSockets) to retrieve the arguments from.
 *
 * @publicApi
 */
export interface ArgumentsHost<TAdapter = never> {
  /**
   * Returns the array of arguments being passed to the handler.
   */
  getArgs<T extends Array<any> = any[]>(): T;
  /**
   * Returns a particular argument by index.
   * @param index index of argument to retrieve
   */
  getArgByIndex<T = any>(index: number): T;
  /**
   * Switch context to RPC.
   * @returns interface with methods to retrieve RPC arguments
   */
  switchToRpc(): RpcArgumentsHost;
  /**
   * Switch context to HTTP.
   * @returns interface with methods to retrieve HTTP arguments
   */
  switchToHttp(): HttpArgumentsHost<TAdapter>;
  /**
   * Switch context to WebSockets.
   * @returns interface with methods to retrieve WebSockets arguments
   */
  switchToWs(): WsArgumentsHost;
  /**
   * Returns the current execution context type (string)
   */
  getType<TContext extends string = ContextType>(): TContext;
}
