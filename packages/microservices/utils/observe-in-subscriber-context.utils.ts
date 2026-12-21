import { AsyncResource } from 'async_hooks';
import { Observable } from 'rxjs';

/**
 * Delivers the notifications of `source` to each subscriber in the async
 * context it subscribed in, so that it reads its own AsyncLocalStorage stores.
 *
 * A client gets its replies through the listeners of a shared connection,
 * which run in the async context of whatever opened that connection: another
 * request, or none when the client connected at startup.
 */
export function observeInSubscriberContext<T>(
  source: Observable<T>,
): Observable<T> {
  return new Observable<T>(subscriber => {
    // Not "AsyncResource.bind()", for the reasons given at "createAsyncScope()"
    // in "@nestjs/core/interceptors/interceptors-consumer"
    const asyncScope = new AsyncResource('ClientProxy');
    return source.subscribe({
      next: value =>
        asyncScope.runInAsyncScope(subscriber.next, subscriber, value),
      error: err =>
        asyncScope.runInAsyncScope(subscriber.error, subscriber, err),
      complete: () =>
        asyncScope.runInAsyncScope(subscriber.complete, subscriber),
    });
  });
}
