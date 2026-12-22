import { Observable, of } from 'rxjs';
import { BaseRpcExceptionFilter } from './base-rpc-exception-filter.js';
import { RpcException } from './rpc-exception.js';
import {
  type RpcExceptionFilterMetadata,
  selectExceptionFilterMetadata,
  isEmptyArray,
  isFunction,
  isUndefined,
} from '@nestjs/common/internal';
import type { ArgumentsHost } from '@nestjs/common';
import { InvalidExceptionFilterException } from '@nestjs/core/internal';

/**
 * @publicApi
 */
export class RpcExceptionsHandler extends BaseRpcExceptionFilter {
  private filters: RpcExceptionFilterMetadata[] = [];

  /**
   * @param reportUnhandled Log an `RpcException` no filter matched. An event
   * handler has no response stream to carry it back, so it would be lost.
   */
  public handle(
    exception: Error | RpcException,
    host: ArgumentsHost,
    reportUnhandled = false,
  ): Observable<any> {
    const filterResult$ = this.invokeCustomFilters(exception, host);
    if (isFunction((filterResult$ as any)?.then)) {
      // What an async filter returns is known once it settles. A filter that
      // rejects is left as it is: the caller answers and logs that.
      return Promise.resolve<unknown>(filterResult$).then(result =>
        this.resolveFilterResult(result, exception, host, reportUnhandled),
      ) as unknown as Observable<any>;
    }
    return this.resolveFilterResult(
      filterResult$,
      exception,
      host,
      reportUnhandled,
    );
  }

  private resolveFilterResult(
    result: unknown,
    exception: Error | RpcException,
    host: ArgumentsHost,
    reportUnhandled: boolean,
  ): Observable<any> {
    // `undefined` stands for "not handled": no filter caught the exception,
    // or the one that did returned nothing. Any other falsy result is still
    // the response, wrapped as RxJS accepts only streams from `catchError()`.
    if (!isUndefined(result) && !this.isLeftUnanswered(result)) {
      return (result || of(result)) as Observable<any>;
    }
    return this.handleUnanswered(exception, host, reportUnhandled);
  }

  /**
   * An `Error` that a filter returns is not a reply. A filter written for
   * another context hands it back, e.g. a GraphQL exception filter returns
   * the error for GraphQL to report, and it runs for message handlers too
   * once it is bound to them (as an inherited global filter of a hybrid
   * application is). Sent as the reply, the error would reach the peer as a
   * successful result, with its enumerable properties.
   */
  private isLeftUnanswered(result: unknown): boolean {
    return result instanceof Error;
  }

  private handleUnanswered(
    exception: Error | RpcException,
    host: ArgumentsHost,
    reportUnhandled: boolean,
  ): Observable<any> {
    if (reportUnhandled && exception instanceof RpcException) {
      BaseRpcExceptionFilter.logger.error(exception);
    }
    return super.catch(exception, host);
  }

  public setCustomFilters(filters: RpcExceptionFilterMetadata[]) {
    if (!Array.isArray(filters)) {
      throw new InvalidExceptionFilterException();
    }
    this.filters = filters;
  }

  public invokeCustomFilters<T = any>(
    exception: T,
    host: ArgumentsHost,
  ): Observable<any> | undefined {
    if (isEmptyArray(this.filters)) {
      return;
    }

    const filter = selectExceptionFilterMetadata(this.filters, exception);
    return filter ? filter.func(exception, host) : undefined;
  }
}
