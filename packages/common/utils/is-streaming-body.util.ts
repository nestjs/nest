import type { ExecutionContext } from '../interfaces/index.js';
import { isFunction, isObject } from './shared.utils.js';

/**
 * Whether the router streams this value instead of serializing it: a web
 * `Response`, or an async iterable that is not also a thenable. `@nestjs/core`
 * has its own copy, as it may run against an older `@nestjs/common`.
 */
export function isStreamingBody(value: unknown): boolean {
  return (
    isObject(value) &&
    ((isFunction(value[Symbol.asyncIterator]) && !isFunction(value['then'])) ||
      Object.prototype.toString.call(value) === '[object Response]')
  );
}

/**
 * Whether a value the router would stream is a stream of bytes or chunks (a
 * web `Response` or `ReadableStream`, or a Node stream), rather than an object
 * that can also be iterated (e.g. a page of results).
 */
function isByteStream(value: unknown): boolean {
  return (
    isStreamingBody(value) &&
    (Object.prototype.toString.call(value) === '[object Response]' ||
      isFunction((value as Record<string, unknown>).getReader) ||
      isFunction((value as Record<string, unknown>).pipe))
  );
}

/**
 * Whether the transport sends this value, which the router would stream, as
 * one object (e.g. a page of results that can also be iterated). Microservices
 * and gateways do so with all but streams of bytes. GraphQL also iterates what
 * a subscription returns and, since graphql 17, the value of a list field.
 */
export function isSentWhole(
  context: ExecutionContext,
  value: unknown,
): boolean {
  if (!isStreamingBody(value) || isByteStream(value)) {
    return false;
  }
  const contextType = context.getType?.<string>();
  if (contextType === 'graphql') {
    // The fourth argument of a resolver is its "GraphQLResolveInfo"
    const info = context.getArgByIndex?.(3);
    return (
      info?.operation?.operation !== 'subscription' &&
      !String(info?.returnType).startsWith('[')
    );
  }
  return contextType === 'rpc' || contextType === 'ws';
}
