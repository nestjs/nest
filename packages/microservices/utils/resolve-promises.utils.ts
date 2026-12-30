import { Observable, type OperatorFunction } from 'rxjs';

/**
 * Replaces each promise a stream emits, e.g. as an interceptor passes an async
 * function to `map()`, with the value it resolves to. Values stay in order,
 * and a rejection fails the stream once the values before it were emitted. An
 * error of the stream waits for them too.
 */
export function resolvePromises<T>(): OperatorFunction<T | Promise<T>, T> {
  return source =>
    new Observable<T>(subscriber => {
      // Settles once everything the stream emitted so far was passed on
      let pending: Promise<void> | undefined;

      const inOrder = (notify: () => void | Promise<void>) => {
        const current = (pending ?? Promise.resolve()).then(notify).then(() => {
          // Values no longer have to wait
          if (pending === current) {
            pending = undefined;
          }
        });
        pending = current;
      };

      return source.subscribe({
        next: value => {
          if (value instanceof Promise) {
            // Handled right away: a promise that rejects while it waits for its
            // turn would be an unhandled rejection, which ends the process
            const settled = value.then(
              resolved => () => subscriber.next(resolved),
              error => () => subscriber.error(error),
            );
            inOrder(() => settled.then(notify => notify()));
          } else if (pending) {
            inOrder(() => subscriber.next(value));
          } else {
            subscriber.next(value);
          }
        },
        error: error =>
          pending
            ? inOrder(() => subscriber.error(error))
            : subscriber.error(error),
        complete: () =>
          pending
            ? inOrder(() => subscriber.complete())
            : subscriber.complete(),
      });
    });
}
