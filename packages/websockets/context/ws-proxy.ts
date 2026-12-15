import { EMPTY, from, isObservable } from 'rxjs';
import { catchError, ignoreElements } from 'rxjs/operators';
import { WsExceptionsHandler } from '../exceptions/ws-exceptions-handler.js';
import { ExecutionContextHost } from '@nestjs/core/internal';

export class WsProxy {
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
          catchError(error => {
            const pending = this.handleError(
              exceptionsHandler,
              streamArgs,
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
