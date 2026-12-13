import { LegacyRouteConverter } from '../../router/legacy-route-converter.js';

describe('LegacyRouteConverter', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi
      .spyOn(LegacyRouteConverter['logger'], 'warn')
      .mockImplementation(() => {});
    errorSpy = vi
      .spyOn(LegacyRouteConverter['logger'], 'error')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('tryConvert', () => {
    describe('(.*) wildcard', () => {
      it('should convert trailing (.*) to {*path}', () => {
        expect(LegacyRouteConverter.tryConvert('/users/(.*)')).toBe(
          '/users/{*path}',
        );
      });

      it('should not print warning for root-level /(.*)', () => {
        LegacyRouteConverter.tryConvert('/(.*)', { logs: true });
        expect(warnSpy).not.toHaveBeenCalled();
      });

      it('should print warning for non-root (.*)', () => {
        LegacyRouteConverter.tryConvert('/users/(.*)', { logs: true });
        expect(warnSpy).toHaveBeenCalled();
      });

      it('should convert (.*) without leading slash', () => {
        expect(LegacyRouteConverter.tryConvert('users/(.*)')).toBe(
          'users/{*path}',
        );
      });

      it('should convert trailing (.*) when an earlier * is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/*/b/(.*)', { logs: false }),
        ).toBe('/a/*path2/b/{*path}');
      });

      it('should convert trailing (.*) when an earlier (.*) is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/(.*)/b/(.*)', { logs: false }),
        ).toBe('/a/*path2/b/{*path}');
      });
    });

    describe('* wildcard', () => {
      it('should convert trailing * to {*path}', () => {
        expect(LegacyRouteConverter.tryConvert('/users/*')).toBe(
          '/users/{*path}',
        );
      });

      it('should not print warning for root-level /*', () => {
        LegacyRouteConverter.tryConvert('/*', { logs: true });
        expect(warnSpy).not.toHaveBeenCalled();
      });

      it('should print warning for non-root *', () => {
        LegacyRouteConverter.tryConvert('/users/*', { logs: true });
        expect(warnSpy).toHaveBeenCalled();
      });

      it('should convert the trailing * when an earlier * is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/*/b/*', { logs: false }),
        ).toBe('/a/*path2/b/{*path}');
      });

      it('should convert the trailing * when an earlier (.*) is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/(.*)/b/*', { logs: false }),
        ).toBe('/a/*path2/b/{*path}');
      });

      it('should convert a trailing * with no leading static segment', () => {
        expect(LegacyRouteConverter.tryConvert('/*/*', { logs: false })).toBe(
          '/*path0/{*path}',
        );
      });

      it('should convert more than two wildcards', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/*/*/*', { logs: false }),
        ).toBe('/a/*path2/*path4/{*path}');
      });

      it('should not corrupt an asterisk inside a segment', () => {
        expect(LegacyRouteConverter.tryConvert('/a*b/*', { logs: false })).toBe(
          '/a*b/{*path}',
        );
      });

      it('should print warning for multi-wildcard routes', () => {
        LegacyRouteConverter.tryConvert('/a/*/b/*', { logs: true });
        expect(warnSpy).toHaveBeenCalled();
      });
    });

    describe('+ wildcard', () => {
      it('should convert /+ to /*path', () => {
        expect(LegacyRouteConverter.tryConvert('/users/+')).toBe(
          '/users/*path',
        );
      });

      it('should print warning for + wildcard', () => {
        LegacyRouteConverter.tryConvert('/users/+', { logs: true });
        expect(warnSpy).toHaveBeenCalled();
      });

      it('should convert /+ when an earlier * is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/*/b/+', { logs: false }),
        ).toBe('/a/*path2/b/*path');
      });

      it('should convert a mid-path + segment to a named param', () => {
        expect(LegacyRouteConverter.tryConvert('/a/+/b', { logs: false })).toBe(
          '/a/*path2/b',
        );
      });

      it('should convert a trailing /+ when an earlier + is present', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/+/b/+', { logs: false }),
        ).toBe('/a/*path2/b/*path');
      });

      it('should convert mixed mid-path * and + segments', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/*/+/b', { logs: false }),
        ).toBe('/a/*path2/*path4/b');
        expect(
          LegacyRouteConverter.tryConvert('/a/+/*/b', { logs: false }),
        ).toBe('/a/*path2/*path4/b');
      });

      it('should not corrupt a plus inside a segment', () => {
        expect(
          LegacyRouteConverter.tryConvert('/a/b+/c', { logs: false }),
        ).toBe('/a/b+/c');
        expect(
          LegacyRouteConverter.tryConvert('/a/+b/c', { logs: false }),
        ).toBe('/a/+b/c');
      });
    });

    describe('mid-path wildcards', () => {
      it('should convert mid-path * segments to named params', () => {
        const result = LegacyRouteConverter.tryConvert('/a/*/b');
        expect(result).toContain('/*path');
        expect(result).toContain('/b');
      });

      it('should print warning for mid-path wildcards', () => {
        LegacyRouteConverter.tryConvert('/a/*/b', { logs: true });
        expect(warnSpy).toHaveBeenCalled();
      });

      it('should convert mid-path (.*) segments to named params', () => {
        expect(
          LegacyRouteConverter.tryConvert('/files/(.*)/download', {
            logs: false,
          }),
        ).toBe('/files/*path6/download');
      });
    });

    describe('no-op routes', () => {
      it('should return route unchanged when no wildcards present', () => {
        expect(LegacyRouteConverter.tryConvert('/users/:id')).toBe(
          '/users/:id',
        );
      });

      it('should return empty route unchanged', () => {
        expect(LegacyRouteConverter.tryConvert('/')).toBe('/');
      });

      it('should return already-valid wildcard routes unchanged', () => {
        expect(LegacyRouteConverter.tryConvert('/users/{*path}')).toBe(
          '/users/{*path}',
        );
      });
    });

    describe('logs option', () => {
      it('should suppress warnings when logs is false', () => {
        LegacyRouteConverter.tryConvert('/users/*', { logs: false });
        expect(warnSpy).not.toHaveBeenCalled();
      });

      it('should print warnings by default', () => {
        LegacyRouteConverter.tryConvert('/users/*');
        expect(warnSpy).toHaveBeenCalled();
      });
    });
  });

  describe('printError', () => {
    it('should log an error message with the route', () => {
      LegacyRouteConverter.printError('/users/*');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Unsupported route path'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('/users/*'),
      );
    });
  });

  describe('printWarning', () => {
    it('should log a warning message with auto-convert note', () => {
      LegacyRouteConverter.printWarning('/users/*');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Attempting to auto-convert'),
      );
    });

    it('should recommend the same form that tryConvert produces', () => {
      const converted = LegacyRouteConverter.tryConvert('/users/*', {
        logs: false,
      });
      expect(converted).toBe('/users/{*path}');

      LegacyRouteConverter.printWarning('/users/*', converted);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(`you should use ${converted}`),
      );
    });
  });
});
