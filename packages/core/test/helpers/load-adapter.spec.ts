import { Logger } from '@nestjs/common';
import { loadAdapter } from '../../helpers/load-adapter.js';

describe('loadAdapter', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const missingPackage = (name: string) =>
    Object.assign(new Error(`Cannot find package '${name}' imported from x`), {
      code: 'ERR_MODULE_NOT_FOUND',
    });

  it('should return the module when import succeeds', async () => {
    const result = await loadAdapter('path', 'TestTransport');
    expect(result).toBeDefined();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('should use loaderFn when provided', async () => {
    const fakeModule = { adapter: true };
    const loaderFn = vi.fn().mockResolvedValue(fakeModule);

    const result = await loadAdapter('anything', 'TestTransport', loaderFn);
    expect(result).toBe(fakeModule);
    expect(loaderFn).toHaveBeenCalledOnce();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('should log error and exit when import fails', async () => {
    await loadAdapter('nonexistent-package-xyz', 'TestTransport');

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('No driver (TestTransport) has been selected'),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should log error and exit when loaderFn does not find the package', async () => {
    const loaderFn = vi.fn().mockRejectedValue(missingPackage('anything'));

    await loadAdapter('anything', 'TestTransport', loaderFn);

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('No driver (TestTransport) has been selected'),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should include install instruction in error message', async () => {
    const loaderFn = vi
      .fn()
      .mockRejectedValue(missingPackage('@nestjs/platform-express'));

    await loadAdapter('@nestjs/platform-express', 'HTTP', loaderFn);

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('$ npm install @nestjs/platform-express'),
    );
  });

  it.each([
    ['a missing dependency of its own', missingPackage('express')],
    ['an error it throws', new Error('Unsupported Node.js version')],
  ])(
    'should print why an installed package failed to load for %s',
    async (_, error) => {
      const loaderFn = vi.fn().mockRejectedValue(error);

      await loadAdapter('@nestjs/platform-express', 'HTTP', loaderFn);

      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
        'The "@nestjs/platform-express" package, the default driver (HTTP), failed to load.',
        error.stack,
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    },
  );

  it('should print the error before it exits when logs are buffered', async () => {
    errorSpy.mockRestore();
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const loaderFn = vi
      .fn()
      .mockRejectedValue(missingPackage('@nestjs/platform-socket.io'));
    Logger.attachBuffer();

    try {
      await loadAdapter('@nestjs/platform-socket.io', 'WebSockets', loaderFn);
    } finally {
      Logger.detachBuffer();
    }

    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining('No driver (WebSockets) has been selected'),
    );
    expect(stderrSpy).toHaveBeenCalledBefore(exitSpy as any);
  });
});
