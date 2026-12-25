import { LogLevel } from '../../../services/logger.service.js';
import { isLogLevelEnabled } from '../../../services/utils/index.js';

describe('isLogLevelEnabled', () => {
  const tests = [
    { inputArgs: ['log', ['log']], expectedReturnValue: true },
    { inputArgs: ['debug', ['debug']], expectedReturnValue: true },
    { inputArgs: ['verbose', ['verbose']], expectedReturnValue: true },
    { inputArgs: ['error', ['error']], expectedReturnValue: true },
    { inputArgs: ['warn', ['warn']], expectedReturnValue: true },
    /** explicitly included + log level is higher than target */
    { inputArgs: ['log', ['error', 'log']], expectedReturnValue: true },
    { inputArgs: ['warn', ['warn', 'error']], expectedReturnValue: true },
    { inputArgs: ['debug', ['warn', 'debug']], expectedReturnValue: true },
    { inputArgs: ['verbose', ['error', 'verbose']], expectedReturnValue: true },
    /** not explicitly included + log level is higher than target */
    { inputArgs: ['log', ['error', 'warn']], expectedReturnValue: false },
    { inputArgs: ['verbose', ['warn']], expectedReturnValue: false },
    { inputArgs: ['debug', ['warn', 'error']], expectedReturnValue: false },
    { inputArgs: ['warn', ['error']], expectedReturnValue: false },
  ];

  for (const { inputArgs, expectedReturnValue } of tests) {
    describe(`when log levels = [${inputArgs[1] as string}]`, () => {
      describe(`and target level is "${inputArgs[0] as string}"`, () => {
        it('should return true', () => {
          expect(
            isLogLevelEnabled(...(inputArgs as [LogLevel, LogLevel[]])),
          ).toBe(expectedReturnValue);
        });
      });
    });
  }

  describe(`when log levels = undefined`, () => {
    it('should return false', () => {
      expect(isLogLevelEnabled('warn', undefined)).toBe(false);
    });
  });

  describe(`when log levels contain only unrecognized values`, () => {
    const allLevels: LogLevel[] = [
      'verbose',
      'debug',
      'log',
      'warn',
      'error',
      'fatal',
    ];
    const unknownLevelArrays: LogLevel[][] = [
      ['info' as LogLevel],
      ['invalid' as LogLevel, 'warning' as LogLevel],
      ['' as LogLevel],
    ];

    for (const logLevels of unknownLevelArrays) {
      describe(`when log levels = [${logLevels.join(', ')}]`, () => {
        for (const targetLevel of allLevels) {
          it(`should return false for "${targetLevel}"`, () => {
            expect(isLogLevelEnabled(targetLevel, logLevels)).toBe(false);
          });
        }
      });
    }
  });

  describe(`when log levels mix unrecognized and valid values`, () => {
    const logLevels: LogLevel[] = ['info' as LogLevel, 'warn'];

    it('should enable levels at or above the valid level', () => {
      expect(isLogLevelEnabled('error', logLevels)).toBe(true);
      expect(isLogLevelEnabled('warn', logLevels)).toBe(true);
    });

    it('should disable levels below the valid level', () => {
      expect(isLogLevelEnabled('log', logLevels)).toBe(false);
      expect(isLogLevelEnabled('verbose', logLevels)).toBe(false);
    });
  });

  describe(`when log levels = [verbose]`, () => {
    it('should return true for "debug"', () => {
      expect(isLogLevelEnabled('debug', ['verbose'])).toBe(true);
    });
  });
});
