import { concat, lastValueFrom, of, Subject, throwError, toArray } from 'rxjs';
import { WsProxy } from '../../context/ws-proxy.js';
import { WsException } from '../../errors/ws-exception.js';
import { WsExceptionsHandler } from '../../exceptions/ws-exceptions-handler.js';

describe('WsProxy', () => {
  let routerProxy: WsProxy;
  let handler: WsExceptionsHandler;

  beforeEach(() => {
    handler = new WsExceptionsHandler();
    routerProxy = new WsProxy();
  });

  describe('create', () => {
    it('should method return thunk', () => {
      const proxy = routerProxy.create(async (client, data) => {}, handler);
      expect(typeof proxy === 'function').toBe(true);
    });

    it('should method encapsulate callback passed as argument', async () => {
      const handleSpy = vi
        .spyOn(handler, 'handle')
        .mockImplementation(() => {});
      const proxy = routerProxy.create(async (client, data) => {
        throw new WsException('test');
      }, handler);
      await proxy(null, null);
      expect(handleSpy).toHaveBeenCalledOnce();
    });

    it('should attach "catchError" operator when observable was returned', async () => {
      const handleSpy = vi
        .spyOn(handler, 'handle')
        .mockImplementation(() => {});
      const proxy = routerProxy.create(async (client, data) => {
        return throwError(() => new WsException('test'));
      }, handler);
      (await proxy(null, null)).subscribe({
        error: () => {
          expect(handleSpy).toHaveBeenCalledOnce();
        },
      });
    });

    it('should not hand the message data to the filters of a stream that errors later', async () => {
      const handleSpy = vi
        .spyOn(handler, 'handle')
        .mockImplementation(() => {});
      const client = {};
      const proxy = routerProxy.create(
        async () => throwError(() => new WsException('test')),
        handler,
        'events',
      );

      await lastValueFrom(await proxy(client, { large: 'message' }), {
        defaultValue: undefined,
      });

      const [, host] = handleSpy.mock.calls[0];
      const ws = host.switchToWs();
      expect(ws.getClient()).toBe(client);
      expect(ws.getData()).toBeUndefined();
      expect(ws.getPattern()).toBe('events');
    });

    describe('when the observable emits promises', () => {
      const flush = () => new Promise(resolve => setImmediate(resolve));

      it('should emit their values in the order of the promises', async () => {
        let resolveFirst!: (value: string) => void;
        const first = new Promise<string>(resolve => (resolveFirst = resolve));
        const proxy = routerProxy.create(
          async () => of(first, 'second', Promise.resolve('third')),
          handler,
        );

        const values = lastValueFrom((await proxy(null, null)).pipe(toArray()));
        await flush();
        resolveFirst('first');

        expect(await values).toEqual(['first', 'second', 'third']);
      });

      it('should hand a rejection to the exception filters once it is its turn', async () => {
        const handleSpy = vi
          .spyOn(handler, 'handle')
          .mockImplementation(() => {});
        const error = new WsException('test');
        const source$ = new Subject<unknown>();
        const proxy = routerProxy.create(async () => source$, handler);
        const emitted: unknown[] = [];
        (await proxy(null, null)).subscribe((value: unknown) =>
          emitted.push(value),
        );

        let resolveFirst!: (value: string) => void;
        source$.next(new Promise(resolve => (resolveFirst = resolve)));
        source$.next(Promise.reject(error));
        source$.next('third');
        await flush();
        expect(handleSpy).not.toHaveBeenCalled();

        resolveFirst('first');
        await flush();
        expect(emitted).toEqual(['first']);
        expect(handleSpy).toHaveBeenCalledExactlyOnceWith(
          error,
          expect.anything(),
        );
        expect(source$.observed).toBe(false);
      });

      it('should emit the values that precede an error of the observable', async () => {
        const handleSpy = vi
          .spyOn(handler, 'handle')
          .mockImplementation(() => {});
        const proxy = routerProxy.create(
          async () =>
            concat(
              of(Promise.resolve('first')),
              throwError(() => new WsException('test')),
            ),
          handler,
        );

        const values = (await proxy(null, null)).pipe(toArray());

        expect(await lastValueFrom(values)).toEqual(['first']);
        expect(handleSpy).toHaveBeenCalledOnce();
      });
    });

    describe('when an asynchronous exception filter handles the error', () => {
      let finishFilter: () => void;
      beforeEach(() => {
        vi.spyOn(handler, 'handle').mockImplementation(
          () => new Promise<void>(resolve => (finishFilter = resolve)),
        );
      });
      const isSettled = async (promise: Promise<unknown>) => {
        let settled = false;
        void promise.then(() => (settled = true));
        await new Promise(resolve => setImmediate(resolve));
        return settled;
      };

      it('should resolve once the filter is done', async () => {
        const proxy = routerProxy.create(async () => {
          throw new WsException('test');
        }, handler);

        const result = proxy(null, null);
        expect(await isSettled(result)).toBe(false);

        finishFilter();
        expect(await isSettled(result)).toBe(true);
      });

      it('should complete the returned observable once the filter is done', async () => {
        const proxy = routerProxy.create(
          async () => throwError(() => new WsException('test')),
          handler,
        );

        const completed = lastValueFrom(await proxy(null, null), {
          defaultValue: 'completed',
        });
        expect(await isSettled(completed)).toBe(false);

        finishFilter();
        expect(await completed).toBe('completed');
      });
    });

    it('should reject when an asynchronous exception filter rejects', async () => {
      const error = new Error('filter failed');
      vi.spyOn(handler, 'handle').mockImplementation(() =>
        Promise.reject(error),
      );
      const proxy = routerProxy.create(async () => {
        throw new WsException('test');
      }, handler);

      await expect(proxy(null, null)).rejects.toBe(error);
    });
  });
});
