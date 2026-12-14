import { EMPTY, EmptyError, of, throwError } from 'rxjs';
import { ExternalExceptionFilter } from '../../exceptions/external-exception-filter.js';
import { ExternalExceptionsHandler } from '../../exceptions/external-exceptions-handler.js';

describe('ExternalExceptionsHandler', () => {
  let handler: ExternalExceptionsHandler;

  beforeEach(() => {
    handler = new ExternalExceptionsHandler();

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore The 'logger' property is private but we want to avoid showing useless error logs
    ExternalExceptionFilter.logger.error = () => {};
  });

  describe('next', () => {
    it('should method returns expected stream with message when exception is unknown', () => {
      const error = new Error();
      expect(() => handler.next(error, null!)).toThrow(error);
    });
    describe('when "invokeCustomFilters" returns value', () => {
      const observable$ = of(true);
      beforeEach(() => {
        vi.spyOn(handler, 'invokeCustomFilters').mockReturnValue(
          observable$ as any,
        );
      });
      it('should return the last value of the observable', async () => {
        await expect(handler.next(new Error(), null!)).resolves.toBe(true);
      });
    });
    describe('when a filter returns a stream or a promise', () => {
      const exception = new Error('refused');
      const reply = { status: 'error', message: 'Internal server error' };
      const nextWith = (func: () => unknown) => {
        handler.setCustomFilters([{ exceptionMetatypes: [], func }] as any);
        return handler.next(exception, null!);
      };

      it('should reject when the filter returns a stream that fails', async () => {
        await expect(nextWith(() => throwError(() => reply))).rejects.toBe(
          reply,
        );
      });
      it('should reject when an async filter resolves to a stream that fails', async () => {
        await expect(
          nextWith(async () => throwError(() => reply)),
        ).rejects.toBe(reply);
      });
      it('should reject when an async filter rejects', async () => {
        await expect(nextWith(() => Promise.reject(reply))).rejects.toBe(reply);
      });
      it('should resolve to the last value of the stream an async filter resolves to', async () => {
        await expect(nextWith(async () => of(1, 2))).resolves.toBe(2);
      });
      it('should reject when the stream is empty', async () => {
        await expect(nextWith(() => EMPTY)).rejects.toBeInstanceOf(EmptyError);
      });
      it.each([undefined, null, false, 0, ''])(
        'should resolve to %j when an async filter returns it',
        async value => {
          await expect(nextWith(async () => value)).resolves.toBe(value);
        },
      );
    });
    describe('when a filter catches the exception', () => {
      class TestException extends Error {}

      it.each([null, false, 0, ''])(
        'should return %j when the filter returns it',
        value => {
          handler.setCustomFilters([
            { exceptionMetatypes: [TestException], func: () => value },
          ]);
          expect(handler.next(new TestException(), null!)).toBe(value);
        },
      );
      it('should rethrow the exception when the filter returns nothing', () => {
        const exception = new TestException('unhandled');
        handler.setCustomFilters([
          { exceptionMetatypes: [TestException], func: () => undefined },
        ]);
        expect(() => handler.next(exception, null!)).toThrow(exception);
      });
    });
    describe('when no filter catches the exception', () => {
      it('should rethrow the exception', () => {
        class AnotherTestException {}
        const exception = new Error('uncaught');
        handler.setCustomFilters([
          { exceptionMetatypes: [AnotherTestException], func: () => null },
        ]);
        expect(() => handler.next(exception, null!)).toThrow(exception);
      });
    });
  });
  describe('setCustomFilters', () => {
    const filters = ['test', 'test2'];
    it('should set custom filters', () => {
      handler.setCustomFilters(filters as any);
      expect((handler as any).filters).toEqual(filters);
    });
    it('should throw exception when passed argument is not an array', () => {
      expect(() => handler.setCustomFilters(null!)).toThrow();
    });
  });
  describe('invokeCustomFilters', () => {
    describe('when filters array is empty', () => {
      it('should return undefined', () => {
        expect(handler.invokeCustomFilters(null, null!)).toBeUndefined();
      });
    });
    describe('when filters array is not empty', () => {
      let filters, funcSpy;
      class TestException {}
      class AnotherTestException {}

      beforeEach(() => {
        funcSpy = vi.fn();
      });
      describe('when filter exists in filters array', () => {
        beforeEach(() => {
          filters = [{ exceptionMetatypes: [TestException], func: funcSpy }];
          (handler as any).filters = filters;
        });
        it('should call funcSpy', async () => {
          await handler.invokeCustomFilters(new TestException(), null!);
          expect(funcSpy).toHaveBeenCalled();
        });
        it('should call funcSpy with exception and response passed as an arguments', async () => {
          const exception = new TestException();
          await handler.invokeCustomFilters(exception, null!);
          expect(funcSpy).toHaveBeenCalledWith(exception, null);
        });
        it('should return stream', () => {
          const stream$ = of(true);
          funcSpy.mockReturnValue(stream$);
          expect(handler.invokeCustomFilters(new TestException(), null!)).toBe(
            stream$,
          );
        });
      });
      describe('when filter does not exists in filters array', () => {
        beforeEach(() => {
          filters = [
            { exceptionMetatypes: [AnotherTestException], func: funcSpy },
          ];
          (handler as any).filters = filters;
        });
        it('should not call funcSpy', async () => {
          await handler.invokeCustomFilters(new TestException(), null!);
          expect(funcSpy).not.toHaveBeenCalled();
        });
        it('should return undefined', () => {
          expect(
            handler.invokeCustomFilters(new TestException(), null!),
          ).toBeUndefined();
        });
      });
    });
  });
});
