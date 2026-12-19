import {
  from as fromPromise,
  isObservable,
  Observable,
  of,
  throwError,
} from 'rxjs';
import { catchError, finalize, mergeMap, take } from 'rxjs/operators';
import { BaseRpcExceptionFilter } from '../exceptions/base-rpc-exception-filter.js';
import { RpcException } from '../exceptions/rpc-exception.js';
import { RpcExceptionsHandler } from '../exceptions/rpc-exceptions-handler.js';
import { ExecutionContextHost } from '@nestjs/core/internal';

const defaultExceptionFilter = new BaseRpcExceptionFilter();

/**
 * Handles what an exception filter threw, or rejected with, while it was
 * handling an error. No filter has handled that, so it is logged and
 * answered as an unknown error. An exception that returns itself from
 * `getError()` is a signal for the transport rather than an error, e.g.
 * `KafkaRetriableException` asking it to deliver the message again, so it
 * is passed on unchanged.
 */
export function handleExceptionFilterFailure(
  error: unknown,
): Observable<never> {
  if (error instanceof RpcException && error.getError() === error) {
    return throwError(() => error);
  }
  return defaultExceptionFilter.handleUnknownError(error, 'error');
}

export class RpcProxy {
  private readonly keptArgs = new WeakMap<Observable<unknown>, unknown[]>();

  public create(
    targetCallback: (...args: unknown[]) => Promise<Observable<any>>,
    exceptionsHandler: RpcExceptionsHandler,
    reportUnhandledErrors = false,
    handlerObservableNotifier?: (
      context: unknown,
    ) => Observable<unknown> | undefined,
  ): (...args: unknown[]) => Promise<Observable<unknown>> {
    return async (...args: unknown[]) => {
      try {
        const result = await targetCallback(...args);
        if (!isObservable(result)) {
          return result;
        }
        // A stream can stay open long after the request was handled, so its
        // filters get the context but not the message data (the first
        // argument), which would otherwise be kept in memory for as long as
        // it runs. The data stays for an error of an interceptor or hook
        // before the handler returned a stream of its own.
        const streamArgs = args.map((arg, index) =>
          index === 0 ? undefined : arg,
        );
        const notifier = handlerObservableNotifier?.(args[1]);
        if (!notifier) {
          return result.pipe(
            catchError(error =>
              this.handleStreamError(
                exceptionsHandler,
                streamArgs,
                error,
                reportUnhandledErrors,
              ),
            ),
          );
        }
        this.keptArgs.set(result, args);
        const notifierSubscription = notifier.pipe(take(1)).subscribe(() => {
          this.keptArgs.delete(result);
        });
        return result.pipe(
          finalize(() => notifierSubscription.unsubscribe()),
          catchError(error =>
            this.handleStreamError(
              exceptionsHandler,
              this.keptArgs.get(result) ?? streamArgs,
              error,
              reportUnhandledErrors,
            ),
          ),
        );
      } catch (error) {
        // A filter that throws or rejects here rejects the handler promise,
        // which the transport answers as an unknown error and logs
        return this.handleError(
          exceptionsHandler,
          args,
          error,
          reportUnhandledErrors,
        );
      }
    };
  }

  handleError<T>(
    exceptionsHandler: RpcExceptionsHandler,
    args: unknown[],
    error: T,
    reportUnhandledErrors = false,
  ): Observable<unknown> {
    const host = new ExecutionContextHost(args);
    host.setType('rpc');
    return exceptionsHandler.handle(
      error as Error,
      host,
      reportUnhandledErrors,
    );
  }

  /**
   * Runs the filters for the error of a response stream. What a filter
   * throws, or rejects with, would otherwise become the error of the stream,
   * which the transport cannot tell from an error reply the filter returned.
   */
  private handleStreamError(
    exceptionsHandler: RpcExceptionsHandler,
    args: unknown[],
    error: unknown,
    reportUnhandledErrors: boolean,
  ): Observable<unknown> {
    let result: unknown;
    try {
      result = this.handleError(
        exceptionsHandler,
        args,
        error,
        reportUnhandledErrors,
      );
    } catch (filterError) {
      return handleExceptionFilterFailure(filterError);
    }
    return this.transformToObservable(result);
  }

  // `catchError()` would emit the stream an async filter resolves to, iterate
  // a string or an array, and fail on other plain values. Resolve what the
  // filter returns as when the handler rejects instead.
  private transformToObservable(result: unknown): Observable<unknown> {
    return isObservable(result)
      ? result
      : fromPromise(Promise.resolve(result)).pipe(
          // Ahead of "mergeMap": the error of the stream a filter resolves to
          // is its reply, not a failure of the filter
          catchError(handleExceptionFilterFailure),
          mergeMap(val => (isObservable(val) ? val : of(val))),
        );
  }
}
