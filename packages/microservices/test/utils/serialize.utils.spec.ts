import { sendWhenSerialized } from '../../utils/serialize.utils.js';

describe('sendWhenSerialized', () => {
  const flush = () => new Promise(resolve => setImmediate(resolve));

  describe('when the serializer returns a value', () => {
    it('should send it right away', () => {
      const send = vi.fn();
      sendWhenSerialized('packet', send, () => true, vi.fn());
      expect(send).toHaveBeenCalledWith('packet');
    });

    it('should let a throw of "send" reach the caller', () => {
      const error = new Error('send');
      const onError = vi.fn();
      expect(() =>
        sendWhenSerialized(
          'packet',
          () => {
            throw error;
          },
          () => true,
          onError,
        ),
      ).toThrow(error);
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe('when the serializer returns a promise', () => {
    it('should send what it resolves to, once it does', async () => {
      const send = vi.fn();
      sendWhenSerialized(Promise.resolve('packet'), send, () => true, vi.fn());
      expect(send).not.toHaveBeenCalled();

      await flush();
      expect(send).toHaveBeenCalledWith('packet');
    });

    it('should not send when the request is no longer pending', async () => {
      const send = vi.fn();
      sendWhenSerialized(Promise.resolve('packet'), send, () => false, vi.fn());

      await flush();
      expect(send).not.toHaveBeenCalled();
    });

    it('should pass a rejection to "onError"', async () => {
      const error = new Error('serialize');
      const send = vi.fn();
      const onError = vi.fn();
      sendWhenSerialized(Promise.reject(error), send, () => true, onError);

      await flush();
      expect(send).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(error);
    });

    it('should pass a throw of "send" to "onError"', async () => {
      const error = new Error('send');
      const onError = vi.fn();
      sendWhenSerialized(
        Promise.resolve('packet'),
        () => {
          throw error;
        },
        () => true,
        onError,
      );

      await flush();
      expect(onError).toHaveBeenCalledWith(error);
    });

    it('should not pass a rejection to "onError" when the request is no longer pending', async () => {
      const onError = vi.fn();
      sendWhenSerialized(
        Promise.reject(new Error('serialize')),
        vi.fn(),
        () => false,
        onError,
      );

      await flush();
      expect(onError).not.toHaveBeenCalled();
    });
  });
});
