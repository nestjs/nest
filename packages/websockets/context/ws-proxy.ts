import {
  EMPTY,
  from,
  isObservable,
  type Observable,
  type ObservableInput,
  type ObservableNotification,
  of,
  type OperatorFunction,
} from 'rxjs';
import {
  catchError,
  dematerialize,
  ignoreElements,
  map,
  materialize,
} from 'rxjs/operators';
import { WsExceptionsHandler } from '../exceptions/ws-exceptions-handler.js';
import { mergeMapBounded } from '../utils/merge-map-bounded.util.js';
import { ExecutionContextHost } from '@nestjs/core/internal';

/**
 * Replaces each promise a stream emits, e.g. as an interceptor passes an async
 * function to `map()`, with the value it resolves to. Values stay in order,
 * and a rejection fails the stream once the values before it were emitted. An
 * error of the stream waits for them too.
 */
function resolvePromises<T>(): OperatorFunction<T | Promise<T>, T> {
  return source =>
    source.pipe(
      materialize(),
      map((notification): ObservableInput<ObservableNotification<any>> => {
        const { value } = notification;
        // Handled right away: a promise that rejects while it waits for its
        // turn would be an unhandled rejection, which ends the process
        return value instanceof Promise
          ? value.then(
              resolved => ({ kind: 'N', value: resolved }),
              error => ({ kind: 'E', error }),
            )
          : of(notification);
      }),
      mergeMapBounded(notification$ => notification$, 1),
      dematerialize(),
    );
}

export class WsProxy {
  private readonly keptArgs = new WeakMap<Observable<unknown>, unknown[]>();

  public create(
    targetCallback: (...args: unknown[]) => Promise<any>,
    exceptionsHandler: WsExceptionsHandler,
    targetPattern?: string,
  ): (...args: unknown[]) => Promise<any> {
    return async (...args: unknown[]) => {
      args = [...args, targetPattern ?? 'unknown'];
      try {
        const result = await targetCallback(...args);
        if (!isObservable(result)) {
          return result;
        }
        // A stream can stay open long after the message was handled, so its
        // filters get the client and the pattern but not the message data,
        // which would otherwise be kept in memory for as long as it runs
        const streamArgs = args.map((arg, index) =>
          index === 1 ? undefined : arg,
        );
        return result.pipe(
          resolvePromises(),
          catchError(error => {
            const pending = this.handleError(
              exceptionsHandler,
              this.keptArgs.get(result) ?? streamArgs,
              error,
            );
            return pending ? from(pending).pipe(ignoreElements()) : EMPTY;
          }),
        );
      } catch (error) {
        // The message is being handled until an asynchronous exception filter
        // is done, which is what the adapters count ("maxConcurrentMessages")
        const pending = this.handleError(exceptionsHandler, args, error);
        if (pending) {
          await pending;
        }
      }
    };
  }

  /**
   * Interceptors turn the result of every handler into an Observable, which
   * also fails when the handler itself (or a pipe) throws. Its filters get the
   * message data too, until the handler has returned a stream of its own and
   * "releaseArgs()" is called.
   */
  public keepArgs(result$: Observable<unknown>, args: unknown[]) {
    this.keptArgs.set(result$, args);
  }

  public releaseArgs(result$: Observable<unknown>) {
    this.keptArgs.delete(result$);
  }

  handleError<T>(
    exceptionsHandler: WsExceptionsHandler,
    args: unknown[],
    error: T,
  ): void | PromiseLike<unknown> {
    const host = new ExecutionContextHost(args);
    host.setType('ws');
    return exceptionsHandler.handle(error as Error, host);
  }
}
