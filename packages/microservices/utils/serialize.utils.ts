import { isFunction, isObject } from '@nestjs/common/internal';

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  isObject(value) && isFunction((value as PromiseLike<unknown>).then);

/**
 * Passes what a serializer returned for an outgoing request to `send`.
 *
 * A serializer may return a promise (see `Serializer`). `send` then runs once
 * it resolves, provided `isPending()` says that the request was not torn down
 * (or failed) meanwhile, and a rejection, or a throw of `send`, goes to
 * `onError` on the same condition.
 *
 * Any other value is passed on right away, so that a synchronous serializer
 * keeps its timing and a throw of `send` still reaches the caller.
 */
export function sendWhenSerialized<T>(
  serialized: T | PromiseLike<T>,
  send: (serialized: T) => void,
  isPending: () => boolean,
  onError: (err: unknown) => void,
): void {
  if (!isThenable(serialized)) {
    return send(serialized);
  }
  Promise.resolve(serialized)
    .then(value => {
      if (isPending()) {
        send(value);
      }
    })
    .catch(err => {
      if (isPending()) {
        onError(err);
      }
    });
}
