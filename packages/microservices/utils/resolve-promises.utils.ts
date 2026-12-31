import { Logger } from '@nestjs/common';
import { Observable, type OperatorFunction } from 'rxjs';

const logger = new Logger('resolvePromises');

type NotificationKind = 'P' | 'N' | 'E' | 'C';

interface QueuedNotification<T> {
  kind: NotificationKind;
  value?: T | unknown;
  next?: QueuedNotification<T>;
}

/**
 * Replaces each promise a stream emits, e.g. as an interceptor passes an async
 * function to `map()`, with the value it resolves to. Values stay in order,
 * and a rejection fails the stream once the values before it were emitted. An
 * error or completion of the stream waits for them too.
 *
 * Notifications are kept in a linked list rather than chained promises so
 * settling stays O(1) without extra microtask hops, queued items are dropped
 * immediately on unsubscribe, and a synchronous throw while delivering a
 * notification (e.g. from a downstream `finalize()` hook) is logged instead of
 * turning into an unhandled rejection that exits the process.
 */
export function resolvePromises<T>(): OperatorFunction<T | Promise<T>, T> {
  return source =>
    new Observable<T>(subscriber => {
      let head: QueuedNotification<T> | undefined;
      let tail: QueuedNotification<T> | undefined;
      let isDraining = false;

      const deliver = (notify: () => void) => {
        try {
          notify();
        } catch (err) {
          // A downstream throw during next() goes to subscriber.error();
          // one thrown by teardown (e.g. finalize()) while closing finds
          // subscriber.closed true and is logged instead of rejecting unhandled.
          if (!subscriber.closed) {
            try {
              subscriber.error(err);
            } catch (teardownErr) {
              logger.error(teardownErr);
            }
          } else {
            logger.error(err);
          }
        }
      };

      const enqueue = (node: QueuedNotification<T>) => {
        tail = head ? (tail!.next = node) : (head = node);
      };

      const drain = () => {
        isDraining = true;
        try {
          while (head && head.kind !== 'P' && !subscriber.closed) {
            const node = head;
            head = head.next;
            if (!head) {
              tail = undefined;
            }
            if (node.kind === 'N') {
              deliver(() => subscriber.next(node.value as T));
            } else if (node.kind === 'E') {
              deliver(() => subscriber.error(node.value));
            } else {
              deliver(() => subscriber.complete());
            }
          }
        } finally {
          isDraining = false;
        }
      };

      subscriber.add(() => {
        head = undefined;
        tail = undefined;
      });

      subscriber.add(
        source.subscribe({
          next: value => {
            if (value instanceof Promise) {
              const node: QueuedNotification<T> = { kind: 'P' };
              enqueue(node);
              // Handled right away: a promise that rejects while waiting for
              // its turn would otherwise be an unhandled rejection.
              value.then(
                resolved => {
                  if (subscriber.closed) {
                    return;
                  }
                  node.kind = 'N';
                  node.value = resolved;
                  drain();
                },
                error => {
                  if (subscriber.closed) {
                    return;
                  }
                  node.kind = 'E';
                  node.value = error;
                  drain();
                },
              );
            } else if (head || isDraining) {
              enqueue({ kind: 'N', value });
            } else {
              deliver(() => subscriber.next(value));
            }
          },
          error: error => {
            if (head || isDraining) {
              enqueue({ kind: 'E', value: error });
            } else {
              deliver(() => subscriber.error(error));
            }
          },
          complete: () => {
            if (head || isDraining) {
              enqueue({ kind: 'C' });
            } else {
              deliver(() => subscriber.complete());
            }
          },
        }),
      );
    });
}
