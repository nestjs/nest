import { Logger } from '@nestjs/common';
import type { MockInstance } from 'vitest';
import { Subject, of, concat, throwError, lastValueFrom, toArray } from 'rxjs';
import { finalize, map, take } from 'rxjs/operators';
import { resolvePromises } from '../../utils/resolve-promises.utils.js';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function createSeededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('resolvePromises', () => {
  let unhandledRejections: unknown[];
  let loggerErrorSpy: MockInstance;
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  beforeEach(() => {
    unhandledRejections = [];
    loggerErrorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    process.on('unhandledRejection', onUnhandledRejection);
  });

  afterEach(() => {
    loggerErrorSpy.mockRestore();
    process.off('unhandledRejection', onUnhandledRejection);
  });

  it('should emit synchronous values immediately when idle', () => {
    const source$ = new Subject<number | Promise<number>>();
    const emitted: number[] = [];
    let completed = false;
    source$.pipe(resolvePromises()).subscribe({
      next: value => emitted.push(value),
      complete: () => {
        completed = true;
      },
    });

    source$.next(1);
    source$.next(2);
    source$.complete();

    expect(emitted).toEqual([1, 2]);
    expect(completed).toBe(true);
  });

  it('should emit synchronous values immediately once a pending promise drains', async () => {
    const source$ = new Subject<string | Promise<string>>();
    const emitted: string[] = [];
    source$.pipe(resolvePromises()).subscribe(value => emitted.push(value));

    source$.next(Promise.resolve('first'));
    await flush();
    source$.next('second');

    expect(emitted).toEqual(['first', 'second']);
  });

  it('should preserve undefined resolved values in order', async () => {
    let resolveFirst!: (value: undefined) => void;
    const first = new Promise<undefined>(resolve => (resolveFirst = resolve));
    const values = lastValueFrom(
      of(first, undefined, Promise.resolve('last')).pipe(
        resolvePromises(),
        toArray(),
      ),
    );
    resolveFirst(undefined);

    expect(await values).toEqual([undefined, undefined, 'last']);
  });

  it('should preserve FIFO order on re-entrant emissions during drain', async () => {
    const source$ = new Subject<string | Promise<string>>();
    const emitted: string[] = [];
    let resolveFirst!: (value: string) => void;
    const first = new Promise<string>(resolve => (resolveFirst = resolve));

    source$.pipe(resolvePromises()).subscribe(value => {
      emitted.push(value);
      if (value === 'first') {
        source$.next('reentrant');
        source$.complete();
      }
    });

    source$.next(first);
    source$.next('second');
    resolveFirst('first');
    await flush();

    expect(emitted).toEqual(['first', 'second', 'reentrant']);
  });

  it('should log the error and not produce an unhandled rejection when finalize throws on complete after a promise', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const emitted: number[] = [];
    source$
      .pipe(
        resolvePromises(),
        finalize(() => {
          throw new Error('finalize-on-complete');
        }),
      )
      .subscribe(value => emitted.push(value));

    source$.next(Promise.resolve(1));
    source$.complete();
    await flush();

    expect(emitted).toEqual([1]);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).toHaveBeenCalledOnce();
    expect(String(loggerErrorSpy.mock.calls[0][0])).toContain(
      'finalize-on-complete',
    );
  });

  it('should log the error and not produce an unhandled rejection when finalize throws on a rejected promise', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const errors: unknown[] = [];
    const err = new Error('promise-failed');
    source$
      .pipe(
        resolvePromises(),
        finalize(() => {
          throw new Error('finalize-on-reject');
        }),
      )
      .subscribe({ error: error => errors.push(error) });

    source$.next(Promise.reject(err));
    await flush();

    expect(errors).toEqual([err]);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).toHaveBeenCalledOnce();
    expect(String(loggerErrorSpy.mock.calls[0][0])).toContain(
      'finalize-on-reject',
    );
  });

  it('should log the error and not produce an unhandled rejection when finalize throws on a stream error after a promise', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const emitted: number[] = [];
    const errors: unknown[] = [];
    const err = new Error('stream-failed');
    source$
      .pipe(
        resolvePromises(),
        finalize(() => {
          throw new Error('finalize-on-stream-error');
        }),
      )
      .subscribe({
        next: value => emitted.push(value),
        error: error => errors.push(error),
      });

    source$.next(Promise.resolve(1));
    source$.error(err);
    await flush();

    expect(emitted).toEqual([1]);
    expect(errors).toEqual([err]);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).toHaveBeenCalledOnce();
    expect(String(loggerErrorSpy.mock.calls[0][0])).toContain(
      'finalize-on-stream-error',
    );
  });

  it('should route a downstream operator throw during next to error without breaking subsequent subscriptions', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const boom = new Error('map-failed');
    const emitted: number[] = [];
    const errors: unknown[] = [];

    source$
      .pipe(
        resolvePromises(),
        map(value => {
          if (value === 1) {
            throw boom;
          }
          return value;
        }),
      )
      .subscribe({
        next: value => emitted.push(value),
        error: error => errors.push(error),
      });

    source$.next(Promise.resolve(1));
    source$.next(Promise.resolve(2));
    source$.complete();
    await flush();

    expect(emitted).toEqual([]);
    expect(errors).toEqual([boom]);
    expect(source$.observed).toBe(false);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).not.toHaveBeenCalled();
  });

  it('should log a finalize throw while reporting a downstream operator throw', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const boom = new Error('map-failed');
    const errors: unknown[] = [];

    source$
      .pipe(
        resolvePromises(),
        map(() => {
          throw boom;
        }),
        finalize(() => {
          throw new Error('finalize-during-error');
        }),
      )
      .subscribe({ error: error => errors.push(error) });

    source$.next(Promise.resolve(1));
    await flush();

    expect(errors).toEqual([boom]);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).toHaveBeenCalledOnce();
    expect(String(loggerErrorSpy.mock.calls[0][0])).toContain(
      'finalize-during-error',
    );
  });

  it('should log the error and not produce an unhandled rejection if reporting a thrown next error also throws', async () => {
    const source$ = new Subject<number | Promise<number>>();
    const boom = new Error('next-boom');
    const teardownBoom = new Error('error-boom');
    const reported: unknown[] = [];
    const subscriber = new (await import('rxjs')).Subscriber<number>({
      next: () => {
        throw boom;
      },
      error: err => {
        reported.push(err);
        throw teardownBoom;
      },
    });
    vi.spyOn(subscriber, 'next').mockImplementation(() => {
      throw boom;
    });
    vi.spyOn(subscriber, 'error').mockImplementation(err => {
      reported.push(err);
      throw teardownBoom;
    });

    source$.pipe(resolvePromises()).subscribe(subscriber);
    source$.next(Promise.resolve(1));
    await flush();

    expect(reported).toEqual([boom]);
    expect(unhandledRejections).toEqual([]);
    expect(loggerErrorSpy).toHaveBeenCalledExactlyOnceWith(teardownBoom);
  });

  it('should drop queued items on unsubscribe without unhandled rejections', async () => {
    const source$ = new Subject<string | Promise<string>>();
    let resolveFirst!: (value: string) => void;
    const first = new Promise<string>(resolve => (resolveFirst = resolve));
    const emitted: string[] = [];

    const subscription = source$
      .pipe(resolvePromises())
      .subscribe(value => emitted.push(value));

    source$.next(first);
    source$.next(Promise.reject(new Error('late-rejection')));
    source$.next('after');
    subscription.unsubscribe();
    resolveFirst('first');
    await flush();

    expect(emitted).toEqual([]);
    expect(source$.observed).toBe(false);
    expect(unhandledRejections).toEqual([]);
  });

  it('should emit only the first resolved value with take(1) and unsubscribe from source', async () => {
    const source$ = new Subject<string | Promise<string>>();
    const result = await lastValueFrom(
      concat(
        of(Promise.resolve('first'), Promise.resolve('second')),
        source$,
      ).pipe(resolvePromises(), take(1), toArray()),
    );

    expect(result).toEqual(['first']);
    expect(source$.observed).toBe(false);
    expect(unhandledRejections).toEqual([]);
  });

  it('should preserve non-Promise thenables as emitted values', async () => {
    const thenable = {
      then: (resolve: (value: string) => void) => resolve('x'),
    };
    const values = await lastValueFrom(
      of(thenable).pipe(resolvePromises(), toArray()),
    );

    expect(values).toEqual([thenable]);
  });

  it('should satisfy ordering, single-terminal, and no-unhandled-rejection invariants across randomized streams', async () => {
    const rng = createSeededRng(0x5eed1234);

    for (let trial = 0; trial < 200; trial++) {
      const source$ = new Subject<unknown>();
      const expectedBeforeTerminal: unknown[] = [];
      let expectedError: Error | undefined;
      let hitTerminal = false;
      const pendingResolvers: Array<() => void> = [];
      const itemCount = Math.floor(rng() * 12);
      const shouldThrowFinalize = rng() < 0.25;
      const throwOnItem = rng() < 0.2 ? Math.floor(rng() * itemCount) : -1;
      const takeCount = rng() < 0.2 ? 1 + Math.floor(rng() * 3) : Infinity;

      const received: unknown[] = [];
      const errors: unknown[] = [];
      let completions = 0;
      const mapBoom = new Error(`map-boom-${trial}`);

      let stream$ = source$.pipe(resolvePromises());
      if (throwOnItem >= 0) {
        let seen = 0;
        stream$ = stream$.pipe(
          map(value => {
            if (seen++ === throwOnItem) {
              throw mapBoom;
            }
            return value;
          }),
        );
      }
      if (Number.isFinite(takeCount)) {
        stream$ = stream$.pipe(take(takeCount));
      }
      if (shouldThrowFinalize) {
        stream$ = stream$.pipe(
          finalize(() => {
            throw new Error(`finalize-boom-${trial}`);
          }),
        );
      }

      const sub = stream$.subscribe({
        next: value => received.push(value),
        error: err => errors.push(err),
        complete: () => {
          completions++;
        },
      });

      const unsubscribeAt =
        rng() < 0.2 ? Math.floor(rng() * (itemCount + 1)) : -1;

      for (let i = 0; i < itemCount; i++) {
        if (sub.closed) {
          break;
        }
        if (i === unsubscribeAt) {
          try {
            sub.unsubscribe();
          } catch {
            // RxJS throws UnsubscriptionError synchronously when the caller
            // unsubscribes and a finalize() hook throws.
          }
          break;
        }
        const roll = rng();
        if (roll < 0.35) {
          const val = i % 5 === 0 ? undefined : i;
          if (!hitTerminal) {
            expectedBeforeTerminal.push(val);
          }
          source$.next(val);
        } else if (roll < 0.75) {
          const val = i % 4 === 0 ? undefined : `p-${i}`;
          let resolve!: (v: unknown) => void;
          const promise = new Promise(r => (resolve = r));
          pendingResolvers.push(() => resolve(val));
          if (!hitTerminal) {
            expectedBeforeTerminal.push(val);
          }
          source$.next(promise);
        } else {
          const err = new Error(`rej-${trial}-${i}`);
          let reject!: (e: Error) => void;
          const promise = new Promise((_, r) => (reject = r));
          pendingResolvers.push(() => reject(err));
          if (!hitTerminal) {
            hitTerminal = true;
            expectedError = err;
          }
          source$.next(promise);
        }
      }

      const endWithError = rng() < 0.3;
      const streamErr = new Error(`stream-${trial}`);
      if (!sub.closed) {
        if (endWithError) {
          if (!hitTerminal) {
            hitTerminal = true;
            expectedError = streamErr;
          }
          source$.error(streamErr);
        } else {
          source$.complete();
        }
      }

      // Settle promises in shuffled order to expose any ordering bugs.
      for (let i = pendingResolvers.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [pendingResolvers[i], pendingResolvers[j]] = [
          pendingResolvers[j],
          pendingResolvers[i],
        ];
      }
      for (const settle of pendingResolvers) {
        settle();
      }

      await flush();

      // At most one terminal notification.
      expect(errors.length + completions).toBeLessThanOrEqual(1);
      // No unhandled rejections regardless of ordering, teardown throws, or unsubscribe.
      expect(unhandledRejections).toEqual([]);
      // Full-stream trials without map throw / take / manual unsubscribe match oracle exactly.
      if (throwOnItem < 0 && !Number.isFinite(takeCount) && unsubscribeAt < 0) {
        expect(received).toEqual(expectedBeforeTerminal);
        if (expectedError) {
          expect(errors).toEqual([expectedError]);
          expect(completions).toBe(0);
        } else {
          expect(errors).toEqual([]);
          expect(completions).toBe(1);
        }
      }
      // Every received item must match the prefix of expected values in exact order.
      if (throwOnItem < 0 && unsubscribeAt < 0) {
        expect(received).toEqual(
          expectedBeforeTerminal.slice(0, received.length),
        );
      }
    }
  });

  it('should emit errors from concat streams only after preceding promises', async () => {
    const err = new Error('tail-error');
    const emitted: string[] = [];
    const errors: unknown[] = [];

    concat(
      of(Promise.resolve('first')),
      throwError(() => err),
    )
      .pipe(resolvePromises())
      .subscribe({
        next: value => emitted.push(value),
        error: error => errors.push(error),
      });

    await flush();

    expect(emitted).toEqual(['first']);
    expect(errors).toEqual([err]);
  });
});
