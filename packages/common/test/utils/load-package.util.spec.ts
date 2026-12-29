import { Logger } from '../../services/logger.service.js';
import { loadPackage, loadPackageSync } from '../../utils/load-package.util.js';

describe('loadPackage', () => {
  describe('when package is available', () => {
    it('should return package', async () => {
      const result = await loadPackage('reflect-metadata', 'ctx');
      const expected = await import('reflect-metadata');
      expect(result).toEqual(expected);
    });
  });
});

describe.each([
  ['loadPackage', loadPackage],
  ['loadPackageSync', loadPackageSync],
])('%s', (_, load) => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const failWith = (message: string, code?: string) => {
    const error = Object.assign(new Error(message), { code });
    return {
      error,
      loader: () => {
        throw error;
      },
    };
  };

  it('should ask to install a package that is missing', async () => {
    await load('nonexistent-package-xyz', 'ServerRedis');

    expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
      'The "nonexistent-package-xyz" package is missing. Please, make sure to install it to use ServerRedis.',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it.each([
    [
      'a missing dependency of its own',
      `Cannot find package 'denque' imported from /app/node_modules/ioredis/built/Redis.js`,
      'ERR_MODULE_NOT_FOUND',
    ],
    [
      'a missing dependency of its own (CommonJS)',
      `Cannot find module 'denque'\nRequire stack:\n- /app/node_modules/ioredis/built/Redis.js`,
      'MODULE_NOT_FOUND',
    ],
    ['an error it throws', 'Unsupported Node.js version', undefined],
  ])(
    'should print why an installed package failed to load for %s',
    async (__, message, code) => {
      const { error, loader } = failWith(message, code);

      await load('ioredis', 'ServerRedis', loader);

      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
        'The "ioredis" package, required to use ServerRedis, failed to load.',
        error.stack,
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    },
  );
});
