export type ContextType = 'http' | 'ws' | 'rpc';

/**
 * Opt-in defaults for HTTP request and response types across a TypeScript program.
 * Leave this interface unaugmented when applications in the same program use
 * different adapters. The accessors then default to `any`, and callers can
 * supply explicit type arguments for each adapter.
 *
 * After opting in, assignments such as `req.user = user` require the registered
 * request type to declare `user`. Generic overrides, such as Passport's
 * `getRequest<T = any>(context): T`, must forward their explicit type argument
 * to `context.switchToHttp().getRequest<T>()` instead of relying on the default.
 *
 * @example
 * ```ts
 * import type { NodeRequest, NodeResponse } from '@nestjs/platform-node';
 *
 * declare module '@nestjs/common' {
 *   interface HttpAdapterTypes {
 *     request: NodeRequest;
 *     response: NodeResponse;
 *   }
 * }
 * ```
 *
 * @publicApi
 */
export interface HttpAdapterTypes {}

/**
 * Methods to obtain request and response objects.
 *
 * @publicApi
 */
export interface HttpArgumentsHost {
  /**
   * Returns the in-flight `request` object, defaulting to the registered type
   * when available. An explicit type argument takes precedence.
   */
  getRequest<T = HttpAdapterTypes extends { request: infer R } ? R : any>(): T;
  /**
   * Returns the in-flight `response` object, defaulting to the registered type
   * when available. An explicit type argument takes precedence.
   */
  getResponse<
    T = HttpAdapterTypes extends { response: infer R } ? R : any,
  >(): T;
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
export interface ArgumentsHost {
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
  switchToHttp(): HttpArgumentsHost;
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
