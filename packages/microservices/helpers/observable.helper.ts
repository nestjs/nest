import { from as fromPromise, isObservable, Observable, of } from 'rxjs';
import { mergeMap } from 'rxjs/operators';

export function transformResultToObservable(
  resultOrDeferred: any,
): Observable<any> {
  if (resultOrDeferred instanceof Promise) {
    return fromPromise(resultOrDeferred).pipe(
      mergeMap(val => (isObservable(val) ? val : of(val))),
    );
  }
  return isObservable(resultOrDeferred)
    ? resultOrDeferred
    : of(resultOrDeferred);
}
