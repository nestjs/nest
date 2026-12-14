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
export function isByteStream(value: unknown): boolean {
  return (
    isStreamingBody(value) &&
    (Object.prototype.toString.call(value) === '[object Response]' ||
      isFunction((value as Record<string, unknown>).getReader) ||
      isFunction((value as Record<string, unknown>).pipe))
  );
}
