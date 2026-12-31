import { stripVTControlCharacters } from 'node:util';
import {
  ConsoleLogger,
  Logger,
  LoggerService,
  LogLevel,
} from '../../services/index.js';

describe('Logger', () => {
  describe('[static methods]', () => {
    describe('when the default logger is used', () => {
      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let processStderrWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
        processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
        processStderrWriteSpy.mockRestore();
      });

      it('should print one message to the console', () => {
        const message = 'random message';
        const context = 'RandomContext';

        Logger.log(message, context);

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print one message without context to the console', () => {
        const message = 'random message without context';

        Logger.log(message);

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print multiple messages to the console', () => {
        const messages = ['message 1', 'message 2', 'message 3'];
        const context = 'RandomContext';

        Logger.log(messages[0], messages[1], messages[2], context);

        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(3);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(messages[0]);

        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(messages[1]);

        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(messages[2]);
      });

      it('should print one error to the console with context', () => {
        const message = 'random error';
        const context = 'RandomContext';

        Logger.error(message, context);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print one error to the console with stacktrace', () => {
        const message = 'random error';
        const stacktrace = 'Error: message\n    at <anonymous>:1:2';

        Logger.error(message, stacktrace);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStderrWriteSpy.mock.calls[0][0]).not.toContain(`[]`);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
        expect(processStderrWriteSpy.mock.calls[1][0]).toBe(stacktrace + '\n');
      });

      it('should print one error to the console with stacktrace of a multi-line error message', () => {
        const message = 'random error';
        const stacktrace = 'Error: line 1\nline 2\n    at <anonymous>:1:2';

        Logger.error(message, stacktrace);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
        expect(processStderrWriteSpy.mock.calls[1][0]).toBe(stacktrace + '\n');
      });

      it('should print one error without context to the console', () => {
        const message = 'random error without context';

        Logger.error(message);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print error object without context to the console', () => {
        const error = new Error('Random text here');

        Logger.error(error);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `Error: Random text here`,
        );
      });

      it('should serialise a plain JS object (as a message) without context to the console', () => {
        const error = {
          randomError: true,
        };

        Logger.error(error);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();

        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `Object(${Object.keys(error).length})`,
        );
        expect(
          stripVTControlCharacters(processStderrWriteSpy.mock.calls[0][0]),
        ).toContain('randomError: true');
      });

      it('should print one error with stacktrace and context to the console', () => {
        const message = 'random error with context';
        const stacktrace = 'stacktrace';
        const context = 'ErrorContext';

        Logger.error(message, stacktrace, context);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);

        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);

        expect(processStderrWriteSpy.mock.calls[1][0]).toBe(stacktrace + '\n');
        expect(processStderrWriteSpy.mock.calls[1][0]).not.toContain(context);
      });

      it('should print multiple 2 errors and one stacktrace to the console', () => {
        const messages = ['message 1', 'message 2'];
        const stack = 'stacktrace';
        const context = 'RandomContext';

        Logger.error(messages[0], messages[1], stack, context);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(3);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(messages[0]);

        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(messages[1]);

        expect(processStderrWriteSpy.mock.calls[2][0]).not.toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[2][0]).toBe(stack + '\n');
      });
    });

    describe('when the default logger is used and json mode is enabled', () => {
      const logger = new ConsoleLogger({ json: true });

      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let processStderrWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
        processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
        processStderrWriteSpy.mockRestore();
      });

      it('should print error with stack as JSON to the console', () => {
        const errorMessage = 'error message';
        const error = new Error(errorMessage);

        logger.error(error.message, error.stack);

        const json = JSON.parse(processStderrWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('error');
        expect(json.message).toBe(errorMessage);
      });
      it('should log out to stdout as JSON', () => {
        const message = 'message 1';

        logger.log(message);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe(message);
      });
      it('should log out an error to stderr as JSON', () => {
        const message = 'message 1';

        logger.error(message);

        const json = JSON.parse(processStderrWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('error');
        expect(json.message).toBe(message);
      });
      it('should log Map object', () => {
        const map = new Map([
          ['key1', 'value1'],
          ['key2', 'value2'],
        ]);

        logger.log(map);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe(
          `Map(2) { 'key1' => 'value1', 'key2' => 'value2' }`,
        );
      });
      it('should log Set object', () => {
        const set = new Set(['value1', 'value2']);

        logger.log(set);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe(`Set(2) { 'value1', 'value2' }`);
      });
      it('should log bigint', () => {
        const bigInt = BigInt(9007199254740991);

        logger.log(bigInt);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe('9007199254740991');
      });
      it('should log symbol', () => {
        const symbol = Symbol('test');

        logger.log(symbol);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0]?.[0]);

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe('Symbol(test)');
      });
    });

    describe('when the default logger is used, json mode is enabled and compact is false (utils.inspect)', () => {
      const logger = new ConsoleLogger({ json: true, compact: false });

      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let processStderrWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
        processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
        processStderrWriteSpy.mockRestore();
      });

      it('should log out to stdout as JSON (utils.inspect)', () => {
        const message = 'message 1';

        logger.log(message);

        const json = convertInspectToJSON(
          processStdoutWriteSpy.mock.calls[0]?.[0],
        );

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('log');
        expect(json.message).toBe(message);
      });

      it('should log out an error to stderr as JSON (utils.inspect)', () => {
        const message = 'message 1';

        logger.error(message);

        const json = convertInspectToJSON(
          processStderrWriteSpy.mock.calls[0]?.[0],
        );

        expect(json.pid).toBe(process.pid);
        expect(json.level).toBe('error');
        expect(json.message).toBe(message);
      });
    });

    describe('when logging is disabled', () => {
      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let previousLoggerRef: LoggerService;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');

        previousLoggerRef =
          Logger['localInstanceRef'] || Logger['staticInstanceRef'];
        Logger.overrideLogger(false);
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();

        Logger.overrideLogger(previousLoggerRef);
      });

      it('should not print any message to the console', () => {
        const message = 'random message';
        const context = 'RandomContext';

        Logger.log(message, context);

        expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      });
    });
    describe('when custom logger is being used', () => {
      class CustomLogger implements LoggerService {
        log(message: any, context?: string) {}
        error(message: any, trace?: string, context?: string) {}
        warn(message: any, context?: string) {}
      }

      const customLogger = new CustomLogger();
      let previousLoggerRef: LoggerService;

      beforeEach(() => {
        previousLoggerRef =
          Logger['localInstanceRef'] || Logger['staticInstanceRef'];
        Logger.overrideLogger(customLogger);
      });

      afterEach(() => {
        Logger.overrideLogger(previousLoggerRef);
      });

      it('should call custom logger "#log()" method', () => {
        const message = 'random message';
        const context = 'RandomContext';

        const customLoggerLogSpy = vi.spyOn(customLogger, 'log');

        Logger.log(message, context);

        expect(customLoggerLogSpy).toHaveBeenCalled();
        expect(customLoggerLogSpy).toHaveBeenCalledWith(message, context);
      });

      it('should call custom logger "#error()" method', () => {
        const message = 'random message';
        const context = 'RandomContext';

        const customLoggerErrorSpy = vi.spyOn(customLogger, 'error');

        Logger.error(message, context);

        expect(customLoggerErrorSpy).toHaveBeenCalled();
        expect(customLoggerErrorSpy).toHaveBeenCalledWith(message, context);
      });
    });
  });

  describe('ConsoleLogger', () => {
    it('should allow setting and resetting of context', () => {
      const logger = new ConsoleLogger();
      expect(logger['context']).toBeUndefined();
      logger.setContext('context');
      expect(logger['context']).toBe('context');
      logger.resetContext();
      expect(logger['context']).toBeUndefined();

      const loggerWithContext = new ConsoleLogger('context');
      expect(loggerWithContext['context']).toBe('context');
      loggerWithContext.setContext('other');
      expect(loggerWithContext['context']).toBe('other');
      loggerWithContext.resetContext();
      expect(loggerWithContext['context']).toBe('context');
    });

    describe('functions for message', () => {
      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      const logger = new ConsoleLogger();
      const message = 'Hello World';

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
      });
      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
      });

      it('works', () => {
        logger.log(() => message);

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(message);
        // Ensure we didn't serialize the function itself.
        expect(processStdoutWriteSpy.mock.calls[0][0]).not.toContain(' => ');
        expect(processStdoutWriteSpy.mock.calls[0][0]).not.toContain(
          'function',
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).not.toContain(
          'Function',
        );
      });
    });

    describe('classes for message', () => {
      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
      });
      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
      });

      it("should display class's name or empty for anonymous classes", () => {
        const logger = new ConsoleLogger();

        // in-line anonymous class
        logger.log(class {});

        // named class
        class Test {
          publicField = 'public field';
        }
        logger.log(Test);

        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('');
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(Test.name);
      });
    });

    describe('forceConsole option', () => {
      let consoleLogSpy: ReturnType<typeof vi.fn>;
      let consoleErrorSpy: ReturnType<typeof vi.fn>;
      let processStdoutWriteStub: ReturnType<typeof vi.fn>;
      let processStderrWriteStub: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        // Stub process.stdout.write to prevent actual output and track calls
        processStdoutWriteStub = vi
          .spyOn(process.stdout, 'write')
          .mockImplementation(() => ({}) as any);
        processStderrWriteStub = vi
          .spyOn(process.stderr, 'write')
          .mockImplementation(() => ({}) as any);
        consoleLogSpy = vi.spyOn(console, 'log');
        consoleErrorSpy = vi.spyOn(console, 'error');
      });

      afterEach(() => {
        processStdoutWriteStub.mockRestore();
        processStderrWriteStub.mockRestore();
        consoleLogSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      });

      it('should use console.log instead of process.stdout.write when forceConsole is true', () => {
        const logger = new ConsoleLogger({ forceConsole: true });
        const message = 'test message';

        logger.log(message);

        // When forceConsole is true, console.log should be called
        expect(consoleLogSpy).toHaveBeenCalled();
        expect(consoleLogSpy.mock.calls[0][0]).toContain(message);
      });

      it('should use console.error instead of process.stderr.write when forceConsole is true', () => {
        const logger = new ConsoleLogger({ forceConsole: true });
        const message = 'error message';

        logger.error(message);

        expect(consoleErrorSpy).toHaveBeenCalled();
        expect(consoleErrorSpy.mock.calls[0][0]).toContain(message);
      });

      it('should use console.error for stack traces when forceConsole is true', () => {
        const logger = new ConsoleLogger({ forceConsole: true });
        const message = 'error with stack';
        const stack = 'Error: test\n    at <anonymous>:1:1';

        logger.error(message, stack);

        expect(consoleErrorSpy).toHaveBeenCalledTimes(2);
        expect(consoleErrorSpy.mock.calls[0][0]).toContain(message);
        expect(consoleErrorSpy.mock.calls[1][0]).toBe(stack);
      });

      it('should use process.stdout.write when forceConsole is false', () => {
        const logger = new ConsoleLogger({ forceConsole: false });
        const message = 'test message';

        logger.log(message);

        expect(processStdoutWriteStub).toHaveBeenCalled();
        expect(processStdoutWriteStub.mock.calls[0][0]).toContain(message);
        expect(consoleLogSpy).not.toHaveBeenCalled();
      });

      it('should work with JSON mode and forceConsole', () => {
        const logger = new ConsoleLogger({ json: true, forceConsole: true });
        const message = 'json message';

        logger.log(message);

        expect(consoleLogSpy).toHaveBeenCalled();

        const output = consoleLogSpy.mock.calls[0][0];
        const json = JSON.parse(output);
        expect(json.message).toBe(message);
      });
    });
  });

  describe('[instance methods]', () => {
    describe('when the default logger is used', () => {
      const logger = new Logger();

      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let processStderrWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
        processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
        processStderrWriteSpy.mockRestore();
      });

      it('should print one message to the console', () => {
        const message = 'random message';
        const context = 'RandomContext';

        logger.log(message, context);

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print one message without context to the console', () => {
        const message = 'random message without context';

        logger.log(message);

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print multiple messages to the console', () => {
        const messages = ['message 1', 'message 2', 'message 3'];
        const context = 'RandomContext';

        logger.log(messages[0], messages[1], messages[2], context);

        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(3);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(messages[0]);

        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(messages[1]);

        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(
          `[${context}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(messages[2]);
      });

      it('should print one error to the console with context', () => {
        const message = 'random error';
        const context = 'RandomContext';

        logger.error(message, context);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print one error to the console with stacktrace', () => {
        const message = 'random error';
        const stacktrace = new Error('err').stack;

        logger.error(message, stacktrace);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStderrWriteSpy.mock.calls[0][0]).not.toContain(`[]`);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
        expect(processStderrWriteSpy.mock.calls[1][0]).toBe(stacktrace + '\n');
      });

      it('should print one error without context to the console', () => {
        const message = 'random error without context';

        logger.error(message);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
      });

      it('should print one error with stacktrace and context to the console', () => {
        const message = 'random error with context';
        const stacktrace = 'stacktrace';
        const context = 'ErrorContext';

        logger.error(message, stacktrace, context);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);

        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);

        expect(processStderrWriteSpy.mock.calls[1][0]).toBe(stacktrace + '\n');
      });

      it('should print 2 errors and one stacktrace to the console', () => {
        const messages = ['message 1', 'message 2'];
        const stack = 'stacktrace';
        const context = 'RandomContext';

        logger.error(messages[0], messages[1], stack, context);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(3);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(messages[0]);

        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(messages[1]);

        expect(processStderrWriteSpy.mock.calls[2][0]).not.toContain(
          `[${context}]`,
        );
        expect(processStderrWriteSpy.mock.calls[2][0]).toBe(stack + '\n');
      });
    });

    describe('when the default logger is used and global context is set and timestamp enabled', () => {
      const globalContext = 'GlobalContext';
      const logger = new Logger(globalContext, { timestamp: true });

      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let processStderrWriteSpy: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
        processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();
        processStderrWriteSpy.mockRestore();
      });

      it('should print multiple messages to the console and append global context', () => {
        const messages = ['message 1', 'message 2', 'message 3'];

        logger.log(messages[0], messages[1], messages[2]);

        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(3);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          `[${globalContext}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(messages[0]);

        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(
          `[${globalContext}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(messages[1]);
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain('ms');

        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(
          `[${globalContext}]`,
        );
        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain(messages[2]);
        expect(processStdoutWriteSpy.mock.calls[2][0]).toContain('ms');
      });
      it('should log out an error to stderr but not include an undefined log', () => {
        const message = 'message 1';

        logger.error(message);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          `[${globalContext}]`,
        );
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(message);
      });
    });

    describe('when logging is disabled', () => {
      const logger = new Logger();

      let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
      let previousLoggerRef: LoggerService;

      beforeEach(() => {
        processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');

        previousLoggerRef =
          Logger['localInstanceRef'] || Logger['staticInstanceRef'];
        Logger.overrideLogger(false);
      });

      afterEach(() => {
        processStdoutWriteSpy.mockRestore();

        Logger.overrideLogger(previousLoggerRef);
      });

      it('should not print any message to the console', () => {
        const message = 'random message';
        const context = 'RandomContext';

        logger.log(message, context);

        expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      });
    });

    describe('when custom logger is being used', () => {
      class CustomLogger implements LoggerService {
        log(message: any, context?: string) {}
        error(message: any, trace?: string, context?: string) {}
        warn(message: any, context?: string) {}
      }

      describe('with global context', () => {
        const customLogger = new CustomLogger();
        const globalContext = 'RandomContext';
        const originalLogger = new Logger(globalContext);

        let previousLoggerRef: LoggerService;

        beforeEach(() => {
          previousLoggerRef =
            Logger['localInstanceRef'] || Logger['staticInstanceRef'];
          Logger.overrideLogger(customLogger);
        });

        afterEach(() => {
          Logger.overrideLogger(previousLoggerRef);
        });

        it('should call custom logger "#log()" method with context as second argument', () => {
          const message = 'random log message with global context';

          const customLoggerLogSpy = vi.spyOn(customLogger, 'log');

          originalLogger.log(message);

          expect(customLoggerLogSpy).toHaveBeenCalled();
          expect(customLoggerLogSpy).toHaveBeenCalledWith(
            message,
            globalContext,
          );
        });
        it('should call custom logger "#error()" method with context as third argument', () => {
          const message = 'random error message with global context';

          const customLoggerErrorSpy = vi.spyOn(customLogger, 'error');

          originalLogger.error(message);

          expect(customLoggerErrorSpy).toHaveBeenCalled();
          expect(customLoggerErrorSpy).toHaveBeenCalledWith(
            message,
            undefined,
            globalContext,
          );
        });
      });
      describe('without global context', () => {
        const customLogger = new CustomLogger();
        const originalLogger = new Logger();

        let previousLoggerRef: LoggerService;

        beforeEach(() => {
          previousLoggerRef =
            Logger['localInstanceRef'] || Logger['staticInstanceRef'];
          Logger.overrideLogger(customLogger);
        });

        afterEach(() => {
          Logger.overrideLogger(previousLoggerRef);
        });

        it('should call custom logger "#log()" method', () => {
          const message = 'random message';
          const context = 'RandomContext';

          const customLoggerLogSpy = vi.spyOn(customLogger, 'log');

          originalLogger.log(message, context);

          expect(customLoggerLogSpy).toHaveBeenCalled();
          expect(customLoggerLogSpy).toHaveBeenCalledWith(message, context);
        });

        it('should call custom logger "#error()" method', () => {
          const message = 'random message';
          const context = 'RandomContext';

          const customLoggerErrorSpy = vi.spyOn(customLogger, 'error');

          originalLogger.error(message, undefined, context);

          expect(customLoggerErrorSpy).toHaveBeenCalled();
          expect(customLoggerErrorSpy).toHaveBeenCalledWith(
            message,
            undefined,
            context,
          );
        });
      });
    });
  });
  describe('ConsoleLogger', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
    });
    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
    });

    it('should respect maxStringLength when set to 0', () => {
      const consoleLogger = new ConsoleLogger({
        colors: false,
        compact: false,
        maxStringLength: 0,
      });

      consoleLogger.log({ name: 'abcdef' });

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
        "''... 6 more characters",
      );
    });

    it('should respect maxArrayLength when set to 0', () => {
      const consoleLogger = new ConsoleLogger({
        colors: false,
        compact: false,
        maxArrayLength: 0,
      });

      consoleLogger.log({ items: ['a', 'b', 'c'] });

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
        '... 3 more items',
      );
    });

    it('should print arrays and strings in full when their limits are null', () => {
      const consoleLogger = new ConsoleLogger({
        colors: false,
        maxArrayLength: null,
        maxStringLength: null,
      });

      consoleLogger.log({
        items: Array(101).fill('item'),
        text: 'x'.repeat(10001),
      });

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      const output = processStdoutWriteSpy.mock.calls[0][0];
      expect(output.match(/'item'/g)).toHaveLength(101);
      expect(output).toContain('x'.repeat(10001));
    });

    it('should print every level when depth is null', () => {
      const consoleLogger = new ConsoleLogger({
        colors: false,
        depth: null,
      });

      consoleLogger.log({
        a: { b: { c: { d: { e: { f: { g: 'leaf' } } } } } },
      });

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      expect(processStdoutWriteSpy.mock.calls[0][0]).toContain("g: 'leaf'");
    });

    it('should stop at 5 levels when depth is not set', () => {
      const consoleLogger = new ConsoleLogger({ colors: false });

      consoleLogger.log({
        a: { b: { c: { d: { e: { f: { g: 'leaf' } } } } } },
      });

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('f: [Object]');
    });

    it('should not mutate the options object passed to the constructor', () => {
      const options = { json: true };
      new ConsoleLogger(options);

      expect(options).toEqual({ json: true });
    });

    it('should not share log levels between loggers created from one options object', () => {
      const options = {};
      const first = new ConsoleLogger(options);
      const second = new ConsoleLogger(options);

      first.setLogLevels(['error']);

      expect(first.isLevelEnabled('log')).toBe(false);
      expect(second.isLevelEnabled('log')).toBe(true);
      expect(options).toEqual({});
    });

    it('should support custom formatter', () => {
      class CustomConsoleLogger extends ConsoleLogger {
        protected formatMessage(
          logLevel: LogLevel,
          message: unknown,
          pidMessage: string,
          formattedLogLevel: string,
          contextMessage: string,
          timestampDiff: string,
        ) {
          return `Prefix: ${message as string}`;
        }
      }

      const consoleLogger = new CustomConsoleLogger();
      consoleLogger.debug('test');

      expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(`Prefix: test`);
    });

    it('should support custom formatter and colorizer', () => {
      class CustomConsoleLogger extends ConsoleLogger {
        protected formatMessage(
          logLevel: LogLevel,
          message: unknown,
          pidMessage: string,
          formattedLogLevel: string,
          contextMessage: string,
          timestampDiff: string,
        ) {
          const strMessage = this.stringifyMessage(message, logLevel);
          return `Prefix: ${strMessage}`;
        }

        protected colorize(message: string, logLevel: LogLevel): string {
          return `~~~${message}~~~`;
        }
      }

      const consoleLogger = new CustomConsoleLogger();
      consoleLogger.debug('test');

      expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(`Prefix: ~~~test~~~`);
    });

    it('should stringify messages (plain objects extracted as params)', () => {
      class CustomConsoleLogger extends ConsoleLogger {
        protected colorize(message: string, _: LogLevel): string {
          return message;
        }
      }

      const consoleLogger = new CustomConsoleLogger({ colors: false });
      const consoleLoggerSpy = vi.spyOn(
        consoleLogger as any,
        'stringifyMessage',
      );
      // { key: 'str2' } is now extracted as params, not passed through stringifyMessage
      consoleLogger.debug(
        'str1',
        { key: 'str2' },
        ['str3'],
        [{ key: 'str4' }],
        null,
        1,
      );

      // stringifyMessage is called for: 'str1', ['str3'], [{ key: 'str4' }], null, 1
      // { key: 'str2' } is extracted as params
      expect(consoleLoggerSpy.mock.results[0].value).toBe('str1');
      expect(consoleLoggerSpy.mock.results[1].value).toBe(
        `Array(1) [
  'str3'
]`,
      );
      expect(consoleLoggerSpy.mock.results[2].value).toBe(
        `Array(1) [
  {
    key: 'str4'
  }
]`,
      );
      expect(consoleLoggerSpy.mock.results[3].value).toBe('null');
      expect(consoleLoggerSpy.mock.results[4].value).toBe('1');
    });
  });

  describe('ConsoleLogger - structured logging params', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processStdoutWriteSpy = vi.spyOn(process.stdout, 'write');
      processStderrWriteSpy = vi.spyOn(process.stderr, 'write');
    });
    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();
    });

    describe('text mode', () => {
      class DeterministicConsoleLogger extends ConsoleLogger {
        protected formatPid() {
          return '[Nest] 123  - ';
        }

        protected getTimestamp(): string {
          return '01/01/2026, 12:00:00 AM';
        }

        protected updateAndGetTimestampDiff(): string {
          return '';
        }
      }

      it('should inline single plain object as params after message', () => {
        const logger = new DeterministicConsoleLogger({ colors: false });
        logger.log('User created', { userId: 1 });

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(
          '[Nest] 123  - 01/01/2026, 12:00:00 AM     LOG User created { userId: 1 }\n',
        );
      });

      it('should merge multiple plain objects into single params', () => {
        const logger = new DeterministicConsoleLogger({ colors: false });
        logger.log('Request', { userId: 1 }, { reqId: 'abc' });

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(
          "[Nest] 123  - 01/01/2026, 12:00:00 AM     LOG Request { userId: 1, reqId: 'abc' }\n",
        );
      });

      it('should print a "__proto__" key of the params', () => {
        const logger = new DeterministicConsoleLogger({ colors: false });
        logger.warn('Rejected', JSON.parse('{"a":1,"__proto__":{"b":2}}'));

        expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(
          "[Nest] 123  - 01/01/2026, 12:00:00 AM    WARN Rejected { a: 1, ['__proto__']: { b: 2 } }\n",
        );
      });

      it('should print the params when one of their getters throws', () => {
        const logger = new DeterministicConsoleLogger({ colors: false });
        logger.log('State', {
          a: 1,
          get b() {
            throw new Error('not ready');
          },
        });

        expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(
          '[Nest] 123  - 01/01/2026, 12:00:00 AM     LOG State { a: 1, b: [Getter] }\n',
        );
      });

      it('should treat plain object as first arg as message, not params', () => {
        const logger = new ConsoleLogger({ colors: false });
        logger.log({ randomError: true });

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(output).toContain('Object(1)');
        expect(output).toContain('randomError: true');
      });

      it('should keep strings as messages and extract objects as params', () => {
        const logger = new DeterministicConsoleLogger({ colors: false });
        logger.log('msg1', 'msg2', { meta: true }, 'Context');

        // msg1 and msg2 are messages, { meta: true } is params, 'Context' is context
        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toBe(
          '[Nest] 123  - 01/01/2026, 12:00:00 AM     LOG [Context] msg1 { meta: true }\n',
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toBe(
          '[Nest] 123  - 01/01/2026, 12:00:00 AM     LOG [Context] msg2 { meta: true }\n',
        );
      });

      it('should not treat arrays as params', () => {
        const logger = new ConsoleLogger({ colors: false });
        logger.log('msg', [1, 2, 3]);

        // Array stays as a separate message, not params
        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('msg');
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain('Array(3)');
      });
    });

    describe('JSON mode', () => {
      it('should include params under params key', () => {
        const logger = new ConsoleLogger({ json: true });
        logger.log('User created', { userId: 1 }, 'UserService');

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('User created');
        expect(json.context).toBe('UserService');
        expect(json.params).toEqual({ userId: 1 });
      });

      it('should not include params key when no objects are passed', () => {
        const logger = new ConsoleLogger({ json: true });
        logger.log('simple message');

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('simple message');
        expect(json.params).toBeUndefined();
      });

      it('should include params, stack, and context for error', () => {
        const logger = new ConsoleLogger({ json: true });
        const stack = 'Error: test\n    at <anonymous>:1:1';
        logger.error('fail', { reqId: 'abc' }, stack, 'AppService');

        const json = JSON.parse(processStderrWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('fail');
        expect(json.context).toBe('AppService');
        expect(json.stack).toBe(stack);
        expect(json.params).toEqual({ reqId: 'abc' });
      });

      it('should keep reserved keys nested under params by default', () => {
        const logger = new ConsoleLogger({ json: true });
        logger.log(
          'User created',
          { message: 'override', level: 'debug' },
          'UserService',
        );

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.level).toBe('log');
        expect(json.message).toBe('User created');
        expect(json.context).toBe('UserService');
        expect(json.params).toEqual({ message: 'override', level: 'debug' });
      });

      it('should flatten params to root when flattenParams is true', () => {
        const logger = new ConsoleLogger({ json: true, flattenParams: true });
        logger.log('User created', { userId: 1, action: 'create' }, 'Svc');

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('User created');
        expect(json.context).toBe('Svc');
        expect(json.userId).toBe(1);
        expect(json.action).toBe('create');
        expect(json.params).toBeUndefined();
      });

      it('should preserve Object.prototype key names when flattenParams is true', () => {
        const logger = new ConsoleLogger({ json: true, flattenParams: true });
        logger.log(
          'Metadata',
          { constructor: 'UserController', toString: 'custom', valueOf: 1 },
          'Svc',
        );

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.constructor).toBe('UserController');
        expect(json.toString).toBe('custom');
        expect(json.valueOf).toBe(1);
      });

      it.each([
        ['under "params"', false],
        ['at the root when flattenParams is true', true],
      ])('should include a "__proto__" key of the params %s', (_, flatten) => {
        const logger = new ConsoleLogger({
          json: true,
          flattenParams: flatten,
        });
        logger.warn('Rejected', JSON.parse('{"a":1,"__proto__":{"b":2}}'));

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        const params = flatten ? json : json.params;
        expect(params.a).toBe(1);
        expect(
          Object.getOwnPropertyDescriptor(params, '__proto__')?.value,
        ).toEqual({ b: 2 });
      });

      it.each([
        ['', {}],
        [' and flattenParams is true', { flattenParams: true }],
        [' and redact is set', { redact: ['password'] }],
      ])(
        'should log the message when a getter of the params throws%s',
        (_, options) => {
          const logger = new ConsoleLogger({ json: true, ...options });
          logger.log('State', {
            a: 1,
            get b() {
              throw new Error('not ready');
            },
          });

          expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
          expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('State');
        },
      );

      it('should not let a "toJSON" function of the params replace the record when flattenParams is true', () => {
        const logger = new ConsoleLogger({ json: true, flattenParams: true });
        logger.warn('Rejected', { toJSON: () => ({ b: 2 }), a: 1 });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json).toEqual({
          level: 'warn',
          pid: process.pid,
          timestamp: expect.any(Number),
          message: 'Rejected',
          a: 1,
        });
      });

      it('should keep a "toJSON" param that is not a function when flattenParams is true', () => {
        const logger = new ConsoleLogger({ json: true, flattenParams: true });
        logger.warn('Rejected', { toJSON: 'x' });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('Rejected');
        expect(json.toJSON).toBe('x');
      });

      it('should log the value of a getter of the params', () => {
        const logger = new ConsoleLogger({ json: true });
        logger.log('State', {
          get a() {
            return 1;
          },
        });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params).toEqual({ a: 1 });
      });

      it('should handle error with params but no stack', () => {
        const logger = new ConsoleLogger({ json: true });
        logger.error('fail', { reqId: 'abc' }, 'AppService');

        const json = JSON.parse(processStderrWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('fail');
        expect(json.context).toBe('AppService');
        expect(json.params).toEqual({ reqId: 'abc' });
        expect(json.stack).toBeUndefined();
      });

      it('should treat trailing stack-like string as stack when params are present', () => {
        const logger = new ConsoleLogger({ json: true });
        const stack = 'Error: test\n    at AppService.run (app.ts:1:1)';
        logger.error('fail', { reqId: 'abc' }, stack);

        const json = JSON.parse(processStderrWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('fail');
        expect(json.context).toBeUndefined();
        expect(json.params).toEqual({ reqId: 'abc' });
        expect(json.stack).toBe(stack);
      });
    });

    describe('structuredParams: false (legacy behavior)', () => {
      it('should treat plain objects as separate messages in text mode', () => {
        const logger = new ConsoleLogger({
          colors: false,
          structuredParams: false,
        });
        logger.log('User created', { userId: 1 });

        // Two write calls: one for the message, one for the object
        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          'User created',
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain('Object(1)');
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain('userId: 1');
      });

      it('should treat plain objects as separate JSON entries', () => {
        const logger = new ConsoleLogger({
          json: true,
          structuredParams: false,
        });
        logger.log('User created', { userId: 1 });

        // Two JSON lines: one for the string, one for the object
        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(2);
        const json1 = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        const json2 = JSON.parse(processStdoutWriteSpy.mock.calls[1][0]);
        expect(json1.message).toBe('User created');
        expect(json1.params).toBeUndefined();
        expect(json2.message).toEqual({ userId: 1 });
      });
    });
  });

  describe('ConsoleLogger - JSON mode', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      processStderrWriteSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
    });
    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();
    });

    describe('circular structures', () => {
      it('should replace circular references instead of throwing', () => {
        const logger = new ConsoleLogger('Ctx', { json: true });
        const payload: Record<string, any> = { id: 1 };
        payload.self = payload;

        expect(() => logger.log('message', payload)).not.toThrow();

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('message');
        // "params" is a merged copy, so the cycle closes one level deeper.
        expect(json.params).toEqual({
          id: 1,
          self: { id: 1, self: '[Circular]' },
        });
      });

      it('should replace circular references in the message itself', () => {
        const logger = new ConsoleLogger({ json: true });
        const list: any[] = [1];
        list.push({ list });

        expect(() => logger.log(list)).not.toThrow();

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toEqual([1, { list: '[Circular]' }]);
      });

      it('should replace circular references next to values with a toJSON()', () => {
        const logger = new ConsoleLogger({ json: true });
        const list: any[] = [new Date(0)];
        list.push({ at: new Date(1), list, data: Buffer.from([1]) });

        expect(() => logger.log(list)).not.toThrow();

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toEqual([
          '1970-01-01T00:00:00.000Z',
          {
            at: '1970-01-01T00:00:00.001Z',
            list: '[Circular]',
            data: { type: 'Buffer', data: [1] },
          },
        ]);
      });

      it('should keep repeated (non-circular) references intact', () => {
        const logger = new ConsoleLogger({ json: true });
        const shared = { a: 1 };

        logger.log('message', { first: shared, second: shared });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params).toEqual({ first: { a: 1 }, second: { a: 1 } });
      });

      it('should still serialize bigint, symbol, Map and Set values', () => {
        const logger = new ConsoleLogger({ json: true });
        const nested: Record<string, any> = {};
        nested.self = nested;
        const payload = {
          big: BigInt(10),
          sym: Symbol('s'),
          map: new Map([['k', 'v']]),
          set: new Set([1]),
          nested,
        };

        logger.log('message', payload);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params).toEqual({
          big: '10',
          sym: 'Symbol(s)',
          map: `Map(1) { 'k' => 'v' }`,
          set: 'Set(1) { 1 }',
          nested: { self: '[Circular]' },
        });
      });

      it('should not throw when a value cannot be serialized', () => {
        const logger = new ConsoleLogger({ json: true });
        const payload = {
          toJSON() {
            throw new Error('boom');
          },
        };

        expect(() => logger.log('message', { payload })).not.toThrow();
        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('message');
      });
    });

    describe('record length', () => {
      it('should cut a record short instead of repeating a shared object without bounds', () => {
        const logger = new ConsoleLogger({ json: true });
        // The shape of class-validator errors: every child error has the
        // validated array as its "target".
        const target = new Array(1_000).fill(0.1234567890123456);
        const errors = target.map(() => ({ target }));

        logger.log('message', { errors });

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        const output: string = processStdoutWriteSpy.mock.calls[0][0];
        // In full, "errors" would be about 19 million characters long.
        expect(output.length).toBeLessThan(1_100_000);
        const json = JSON.parse(output);
        expect(json.level).toBe('log');
        expect(json.message).toBe('message');
        expect(json.params.errors).toHaveLength(1_000);
        expect(json.params.errors[0]).toEqual({ target });
        expect(json.params.errors[999]).toBe('[Truncated]');
      });

      it('should not convert the values past the limit', () => {
        const logger = new ConsoleLogger({ json: true });
        const stringifyReplacer = vi.spyOn(logger as any, 'stringifyReplacer');
        const error = new Error('x'.repeat(10_000));
        const errors = new Array(1_000).fill(error);

        logger.log('message', { errors });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params.errors[0]).toContain('x'.repeat(10_000));
        expect(json.params.errors[999]).toBe('[Truncated]');
        const inspected = stringifyReplacer.mock.calls.filter(
          ([, value]) => value === error,
        );
        // about 100 of the 1,000 fit in the record
        expect(inspected.length).toBeLessThan(200);
      });

      it('should cut a record short when the repeated values are empty strings', () => {
        const logger = new ConsoleLogger({ json: true });
        const tags = new Array(10_000).fill('');
        const copies = new Array(1_000).fill(tags);

        logger.log('message', { copies });

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        const output: string = processStdoutWriteSpy.mock.calls[0][0];
        // In full, "copies" would be about 30 million characters long.
        expect(output.length).toBeLessThan(3_100_000);
        const json = JSON.parse(output);
        expect(json.params.copies).toHaveLength(1_000);
        expect(json.params.copies[0]).toEqual(tags);
        expect(json.params.copies[999]).toBe('[Truncated]');
      });

      it('should not call toJSON() on the values past the limit', () => {
        const logger = new ConsoleLogger({ json: true });
        const toJSON = vi.fn(() => 'x'.repeat(100_000));
        const items = new Array(1_000).fill({ toJSON });

        logger.log('message', { items });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params.items).toHaveLength(1_000);
        expect(json.params.items[0]).toBe('x'.repeat(100_000));
        expect(json.params.items[999]).toBe('[Truncated]');
        expect(toJSON).toHaveBeenCalledWith('0');
        expect(toJSON.mock.calls.length).toBeLessThanOrEqual(11);
      });

      it('should not convert a Buffer for each reference past the limit', () => {
        const logger = new ConsoleLogger({ json: true });
        // A Buffer is written as an array of one number per byte.
        const attachment = Buffer.alloc(100_000, 1);
        const attachments = new Array(100).fill(attachment);
        const toJSON = vi.spyOn(Buffer.prototype, 'toJSON');
        let calls: number;

        try {
          logger.log('message', { attachments });
        } finally {
          calls = toJSON.mock.calls.length;
          toJSON.mockRestore();
        }

        expect(calls).toBeLessThanOrEqual(10);
        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params.attachments).toHaveLength(100);
        expect(json.params.attachments[0]).toEqual(attachment.toJSON());
        expect(json.params.attachments[99]).toBe('[Truncated]');
      });

      it('should write a long record in full when nothing is repeated', () => {
        const logger = new ConsoleLogger({ json: true });
        const items = Array.from({ length: 50_000 }, (_, id) => ({ id }));

        logger.log('message', { items });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params.items).toEqual(items);
      });
    });

    describe('stringifyReplacer', () => {
      it('should inspect a Map with the logger inspect options', () => {
        const logger = new ConsoleLogger({ json: true });

        // Deeper than the default depth of util.inspect (2).
        logger.log('message', {
          map: new Map([['k', { a: { b: { c: 1 } } }]]),
        });

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.params.map).toBe(
          `Map(1) { 'k' => { a: { b: { c: 1 } } } }`,
        );
      });

      it('should call an overridden replacer with the logger as "this"', () => {
        class CustomConsoleLogger extends ConsoleLogger {
          protected stringifyReplacer(key: string, value: unknown) {
            return key === 'context'
              ? `${this.options.prefix}:${value}`
              : super.stringifyReplacer(key, value);
          }
        }
        const logger = new CustomConsoleLogger('Ctx', { json: true });

        logger.log('message');

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.context).toBe('Nest:Ctx');
      });
    });

    describe('function and class messages', () => {
      it('should evaluate a lazy message', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.log(() => 'lazy message');

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('lazy message');
      });

      it('should evaluate a lazy message that returns an object', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.log(() => ({ answer: 42 }));

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toEqual({ answer: 42 });
      });

      it('should not evaluate a lazy message when the level is disabled', () => {
        const logger = new ConsoleLogger({ json: true, logLevels: ['log'] });
        const factory = vi.fn(() => 'expensive');

        logger.debug(factory);

        expect(factory).not.toHaveBeenCalled();
        expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      });

      it("should print a class's name", () => {
        const logger = new ConsoleLogger({ json: true });
        class Test {}

        logger.log(Test);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('Test');
      });

      it("should print a minified class's name", () => {
        const logger = new ConsoleLogger({ json: true });
        // Built from a string, as the test transform would reformat the source.
        const Test = new Function('const Test=class{};return Test')();

        logger.log(Test);

        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('Test');
      });

      it('should evaluate a lazy message when compact is false', () => {
        const logger = new ConsoleLogger({ json: true, compact: false });

        logger.log(() => 'lazy message');

        const json = convertInspectToJSON(
          processStdoutWriteSpy.mock.calls[0][0],
        );
        expect(json.message).toBe('lazy message');
      });
    });

    describe('errors', () => {
      const parseStderr = (index = 0) =>
        JSON.parse(processStderrWriteSpy.mock.calls[index][0]);

      it('should print a message and an error as one record with a structured error', () => {
        const logger = new ConsoleLogger('Ctx', { json: true });
        const error = new Error('boom');

        logger.error('Failed', error);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.level).toBe('error');
        expect(json.message).toBe('Failed');
        expect(json.context).toBe('Ctx');
        expect(json.stack).toBeUndefined();
        expect(json.error).toEqual({
          name: 'Error',
          message: 'boom',
          stack: error.stack,
        });
      });

      it('should keep an explicit context argument', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.error('Failed', new TypeError('boom'), 'Explicit');

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.context).toBe('Explicit');
        expect(json.error.name).toBe('TypeError');
      });

      it('should keep params next to the error', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.error('Failed', new Error('boom'), { reqId: 'abc' });

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.params).toEqual({ reqId: 'abc' });
        expect(json.error.message).toBe('boom');
      });

      it('should use the error message when the error is the message', () => {
        const logger = new ConsoleLogger({ json: true });
        const error = new RangeError('out of range');

        logger.error(error);

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.message).toBe('out of range');
        expect(json.error).toEqual({
          name: 'RangeError',
          message: 'out of range',
          stack: error.stack,
        });
      });

      it('should structure an error passed to other levels', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.warn('Retrying', new Error('timeout'));

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        const json = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(json.message).toBe('Retrying');
        expect(json.error.message).toBe('timeout');
      });

      it('should include primitive own properties such as "code"', () => {
        const logger = new ConsoleLogger({ json: true });
        const error = Object.assign(new Error('refused'), {
          code: 'ECONNREFUSED',
          errno: -61,
          socket: { big: 'object' },
        });

        logger.error('Failed', error);

        const json = parseStderr();
        expect(json.error.code).toBe('ECONNREFUSED');
        expect(json.error.errno).toBe(-61);
        expect(json.error.socket).toBeUndefined();
      });

      it('should keep a primitive "errors" property on an error', () => {
        const logger = new ConsoleLogger({ json: true });
        const error = Object.assign(new Error('Import failed'), {
          rows: 20,
          errors: 3,
        });

        logger.error(error);

        expect(parseStderr().error).toMatchObject({ rows: 20, errors: 3 });
      });

      it('should serialize the "cause" chain recursively', () => {
        const logger = new ConsoleLogger({ json: true });
        const root = new Error('root');
        const inner = new Error('inner', { cause: root });
        const outer = new Error('outer', { cause: inner });

        logger.error('Failed', outer);

        const json = parseStderr();
        expect(json.error.message).toBe('outer');
        expect(json.error.cause).toEqual({
          name: 'Error',
          message: 'inner',
          stack: inner.stack,
          cause: { name: 'Error', message: 'root', stack: root.stack },
        });
      });

      it('should keep a non-error "cause" as is', () => {
        const logger = new ConsoleLogger({ json: true });

        logger.error(
          'Failed',
          new Error('outer', { cause: { status: 503, retry: true } }),
        );

        const json = parseStderr();
        expect(json.error.cause).toEqual({ status: 503, retry: true });
      });

      it('should cap the "cause" chain depth', () => {
        const logger = new ConsoleLogger({ json: true });
        let error = new Error('level 0');
        for (let i = 1; i <= 20; i++) {
          error = new Error(`level ${i}`, { cause: error });
        }

        logger.error('Failed', error);

        const json = parseStderr();
        let depth = 0;
        let current = json.error;
        while (typeof current === 'object' && current.cause !== undefined) {
          current = current.cause;
          depth++;
        }
        expect(depth).toBeLessThan(20);
        expect(current).toBe('[Truncated]');
      });

      it('should not loop on a circular "cause" chain', () => {
        const logger = new ConsoleLogger({ json: true });
        const first = new Error('first');
        const second = new Error('second', { cause: first });
        (first as any).cause = second;

        expect(() => logger.error('Failed', first)).not.toThrow();

        const json = parseStderr();
        expect(json.error.cause.message).toBe('second');
        expect(json.error.cause.cause).toBe('[Circular]');
      });

      it('should serialize the errors of an AggregateError', () => {
        const logger = new ConsoleLogger({ json: true });
        const first = new Error('first');
        const aggregate = new AggregateError(
          [first, 'not an error'],
          'Several failed',
        );

        logger.error('Failed', aggregate);

        const json = parseStderr();
        expect(json.error.name).toBe('AggregateError');
        expect(json.error.message).toBe('Several failed');
        expect(json.error.errors).toEqual([
          { name: 'Error', message: 'first', stack: first.stack },
          'not an error',
        ]);
      });

      it('should serialize the errors of a SuppressedError', () => {
        const logger = new ConsoleLogger({ json: true });
        const error = new Error('dispose failed');
        const suppressed = new Error('handler failed');

        logger.error('Failed', createSuppressedError(error, suppressed));

        const json = parseStderr();
        expect(json.error.name).toBe('SuppressedError');
        expect(json.error.error).toEqual({
          name: 'Error',
          message: 'dispose failed',
          stack: error.stack,
        });
        expect(json.error.suppressed).toEqual({
          name: 'Error',
          message: 'handler failed',
          stack: suppressed.stack,
        });
      });

      it('should redact the errors of a SuppressedError', () => {
        const logger = new ConsoleLogger({ json: true, redact: ['token'] });
        const suppressedError = createSuppressedError(
          Object.assign(new Error('dispose failed'), { token: 'a' }),
          { token: 'b' },
        );

        logger.error('Failed', suppressedError);

        const json = parseStderr();
        expect(json.error.error.token).toBe('[REDACTED]');
        expect(json.error.suppressed).toEqual({ token: '[REDACTED]' });
      });

      it('should keep the stack argument convention', () => {
        const logger = new ConsoleLogger({ json: true });
        const error = new Error('boom');

        logger.error(error.message, error.stack, 'Ctx');

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.message).toBe('boom');
        expect(json.stack).toBe(error.stack);
        expect(json.context).toBe('Ctx');
        expect(json.error).toBeUndefined();
      });

      it('should print a stack passed as the only argument as the message', () => {
        const error = new Error('boom');

        new ConsoleLogger('Ctx', { json: true }).error(error.stack);
        new ConsoleLogger('Ctx', { colors: false }).error(error.stack);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(parseStderr().message).toBe(error.stack);
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
          `ERROR [Ctx] ${error.stack}`,
        );
      });

      it('should print one record when the stack is undefined', () => {
        new ConsoleLogger('Ctx', { json: true }).error('Failed', undefined);
        new ConsoleLogger('Ctx', { colors: false }).error('Failed', undefined);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(parseStderr().message).toBe('Failed');
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
          'ERROR [Ctx] Failed',
        );
      });

      it('should structure the error when using compact: false', () => {
        const logger = new ConsoleLogger({ json: true, compact: false });

        logger.error('Failed', new Error('boom'));

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const output = processStderrWriteSpy.mock.calls[0][0];
        expect(output).toContain(`message: 'Failed'`);
        expect(output).toContain(`name: 'Error'`);
        expect(output).toContain(`message: 'boom'`);
      });

      it('should print one record through a "Logger" instance with a context', () => {
        const previousLoggerRef = Logger['staticInstanceRef'];
        Logger.overrideLogger(new ConsoleLogger({ json: true }));
        try {
          new Logger('Ctx').error('Failed', new Error('boom'));
        } finally {
          Logger.overrideLogger(previousLoggerRef!);
        }

        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        const json = parseStderr();
        expect(json.message).toBe('Failed');
        expect(json.context).toBe('Ctx');
        expect(json.error.message).toBe('boom');
      });

      it('should leave text mode output unchanged', () => {
        const logger = new ConsoleLogger({ colors: false });
        const error = new Error('boom');

        logger.error('Failed', error);

        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain('Failed');
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain('Error: boom');
      });
    });
  });

  describe('ConsoleLogger - fatal', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;
    const stack = 'Error: boom\n    at <anonymous>:1:1';

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      processStderrWriteSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
    });
    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();
    });

    it('should print to stderr', () => {
      const logger = new ConsoleLogger({ colors: false });

      logger.fatal('shutting down', 'Ctx');

      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      expect(processStderrWriteSpy).toHaveBeenCalledOnce();
      expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
        'FATAL [Ctx] shutting down',
      );
    });

    it('should print a stack argument like "error" does', () => {
      const logger = new ConsoleLogger({ colors: false });

      logger.fatal('shutting down', stack, 'Ctx');

      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
      expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
        '[Ctx] shutting down',
      );
      expect(processStderrWriteSpy.mock.calls[1][0]).toBe(`${stack}\n`);
    });

    it('should detect a stack passed as the only optional argument', () => {
      const logger = new ConsoleLogger({ colors: false });

      logger.fatal('shutting down', stack);

      expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
      expect(processStderrWriteSpy.mock.calls[1][0]).toBe(`${stack}\n`);
    });

    it('should include the stack in JSON mode', () => {
      const logger = new ConsoleLogger({ json: true });

      logger.fatal('shutting down', stack, 'Ctx');

      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      expect(processStderrWriteSpy).toHaveBeenCalledOnce();
      const json = JSON.parse(processStderrWriteSpy.mock.calls[0][0]);
      expect(json.level).toBe('fatal');
      expect(json.message).toBe('shutting down');
      expect(json.context).toBe('Ctx');
      expect(json.stack).toBe(stack);
    });

    it('should use console.error when forceConsole is true', () => {
      const consoleLogSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      try {
        const logger = new ConsoleLogger({ forceConsole: true });

        logger.fatal('shutting down');

        expect(consoleLogSpy).not.toHaveBeenCalled();
        expect(consoleErrorSpy).toHaveBeenCalledOnce();
      } finally {
        consoleLogSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });

    it('should print to stderr through "Logger"', () => {
      Logger.fatal('static fatal');
      new Logger('Ctx').fatal('instance fatal', stack);

      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      expect(processStderrWriteSpy).toHaveBeenCalledTimes(3);
      expect(processStderrWriteSpy.mock.calls[0][0]).toContain('static fatal');
      expect(processStderrWriteSpy.mock.calls[1][0]).toContain('[Ctx]');
      expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
        'instance fatal',
      );
      expect(processStderrWriteSpy.mock.calls[2][0]).toBe(`${stack}\n`);
    });
  });

  describe('log levels set at runtime', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;
    let previousStaticInstanceRef: LoggerService;
    let previousStaticLogLevels: LogLevel[] | undefined;
    let previousDefaultLoggerLevels: LogLevel[] | undefined;

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      processStderrWriteSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);

      previousStaticInstanceRef = Logger['staticInstanceRef']!;
      previousStaticLogLevels = Logger['logLevels'];
      previousDefaultLoggerLevels = (previousStaticInstanceRef as any).options
        ?.logLevels;
      Logger['logLevels'] = undefined;
    });

    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();

      Logger.overrideLogger(previousStaticInstanceRef);
      Logger['logLevels'] = previousStaticLogLevels;
      if (previousDefaultLoggerLevels) {
        previousStaticInstanceRef.setLogLevels!(previousDefaultLoggerLevels);
      }
    });

    describe('existing "Logger" instances', () => {
      it('should apply levels set with "overrideLogger" after they logged', () => {
        const logger = new Logger('Ctx');
        logger.log('before');
        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();

        Logger.overrideLogger(['error']);
        logger.log('after');
        logger.error('still printed');

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy).toHaveBeenCalledOnce();
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          'still printed',
        );
      });

      it('should apply every subsequent level change', () => {
        const logger = new Logger('Ctx');
        Logger.overrideLogger(['error']);
        logger.log('hidden');

        Logger.overrideLogger(['verbose']);
        logger.verbose('shown');

        expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('shown');
      });
    });

    describe('when logging was disabled before', () => {
      it('should log again at the given levels', () => {
        const logger = new Logger('Ctx');
        Logger.overrideLogger(false);
        logger.error('hidden');
        Logger.error('hidden');
        expect(processStderrWriteSpy).not.toHaveBeenCalled();

        Logger.overrideLogger(['error']);
        logger.log('hidden');
        Logger.log('hidden');
        logger.error('from the instance');
        Logger.error('from the class');

        expect(processStdoutWriteSpy).not.toHaveBeenCalled();
        expect(processStderrWriteSpy).toHaveBeenCalledTimes(2);
        expect(processStderrWriteSpy.mock.calls[0][0]).toContain(
          'from the instance',
        );
        expect(processStderrWriteSpy.mock.calls[1][0]).toContain(
          'from the class',
        );
      });

      it('should report the given levels as enabled', () => {
        Logger.overrideLogger(false);
        Logger.overrideLogger(['warn']);

        expect(Logger.isLevelEnabled('log')).toBe(false);
        expect(Logger.isLevelEnabled('warn')).toBe(true);
        expect(Logger.isLevelEnabled('error')).toBe(true);
      });

      it('should stay disabled until levels or a logger are set', () => {
        Logger.overrideLogger(['error']);
        Logger.overrideLogger(false);
        Logger.error('hidden');

        expect(processStderrWriteSpy).not.toHaveBeenCalled();
        expect(Logger.isLevelEnabled('error')).toBe(false);
      });
    });

    describe('Logger.isLevelEnabled', () => {
      it('should report every level as enabled by default', () => {
        for (const level of [
          'verbose',
          'debug',
          'log',
          'warn',
          'error',
          'fatal',
        ] as LogLevel[]) {
          expect(Logger.isLevelEnabled(level)).toBe(true);
        }
      });

      it('should follow levels set with "overrideLogger"', () => {
        Logger.overrideLogger(['warn']);

        expect(Logger.isLevelEnabled('log')).toBe(false);
        expect(Logger.isLevelEnabled('warn')).toBe(true);
        expect(Logger.isLevelEnabled('error')).toBe(true);
      });

      it('should follow the levels of a "ConsoleLogger" set as the logger', () => {
        Logger.overrideLogger(new ConsoleLogger({ logLevels: ['error'] }));

        expect(Logger.isLevelEnabled('log')).toBe(false);
        expect(Logger.isLevelEnabled('error')).toBe(true);
      });

      it('should report every level as enabled for a custom logger', () => {
        Logger.overrideLogger({
          log: () => {},
          error: () => {},
          warn: () => {},
        });

        expect(Logger.isLevelEnabled('debug')).toBe(true);
      });

      it('should report no level as enabled when logging is disabled', () => {
        Logger.overrideLogger(false);

        expect(Logger.isLevelEnabled('error')).toBe(false);
      });
    });
  });

  describe('ConsoleLogger - redact', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      processStderrWriteSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
    });
    afterEach(() => {
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();
    });

    const stdoutJson = (call = 0) =>
      JSON.parse(processStdoutWriteSpy.mock.calls[call][0]);
    const stderrJson = (call = 0) =>
      JSON.parse(processStderrWriteSpy.mock.calls[call][0]);

    describe('text mode', () => {
      it('should mask params', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['password', 'authorization'],
        });

        logger.log('Login', {
          user: { name: 'john', password: 'hunter2' },
          headers: { Authorization: 'Bearer abc' },
        });

        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(output).toContain(
          "{ user: { name: 'john', password: '[REDACTED]' }, headers: { Authorization: '[REDACTED]' } }",
        );
        expect(output).not.toContain('hunter2');
        expect(output).not.toContain('Bearer abc');
      });

      it('should mask object messages but print string messages as they are', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['password'],
        });

        logger.log({ password: 'hunter2' });
        logger.log('password: hunter2');

        expect(processStdoutWriteSpy.mock.calls[0][0]).toContain(
          "password: '[REDACTED]'",
        );
        expect(processStdoutWriteSpy.mock.calls[1][0]).toContain(
          'password: hunter2',
        );
      });

      it('should mask the value returned by a lazy message', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['password'],
        });

        logger.log(() => ({ password: 'hunter2' }));

        expect(processStdoutWriteSpy.mock.calls[0][0]).not.toContain('hunter2');
      });

      it('should mask the properties of an error in params', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['authorization'],
        });
        const error = Object.assign(new Error('Request failed'), {
          config: { headers: { authorization: 'Bearer abc' } },
        });

        logger.error('Call failed', { error });

        const output = processStderrWriteSpy.mock.calls[0][0];
        expect(output).toContain('Request failed');
        expect(output).toContain("authorization: '[REDACTED]'");
        expect(output).not.toContain('Bearer abc');
      });

      it('should mask the properties under symbol keys', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['authorization'],
        });
        // As an Axios error holds the Node.js request with its headers
        const error = Object.assign(new Error('Request failed'), {
          request: {
            [Symbol('kOutHeaders')]: {
              authorization: ['Authorization', 'Bearer abc'],
            },
          },
        });

        logger.error(error);

        const output = processStderrWriteSpy.mock.calls[0][0];
        expect(output).toContain('Request failed');
        expect(output).toContain("authorization: '[REDACTED]'");
        expect(output).not.toContain('Bearer abc');
      });

      it('should mask the entries of headers, search params and form data', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['authorization', 'token', 'password'],
        });
        const form = new FormData();
        form.append('password', 'hunter2');

        logger.log('Request', {
          headers: new Headers({ authorization: 'Bearer abc' }),
          query: new URLSearchParams('token=xyz'),
          form,
        });

        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(output).toContain("authorization: '[REDACTED]'");
        expect(output).not.toContain('Bearer abc');
        expect(output).not.toContain('xyz');
        expect(output).not.toContain('hunter2');
      });
      it('should mask the credentials and search params of a url', () => {
        const logger = new ConsoleLogger({
          colors: false,
          redact: ['token', 'password'],
        });

        logger.log('Callback', {
          url: new URL('https://admin:hunter2@example.com/cb?token=xyz&page=1'),
        });

        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(output).toContain("'token' => '[REDACTED]'");
        expect(output).toContain("'page' => '1'");
        expect(output).not.toContain('hunter2');
        expect(output).not.toContain('xyz');
      });
    });

    describe('JSON mode', () => {
      it('should mask params', () => {
        const logger = new ConsoleLogger({
          json: true,
          redact: ['password', 'items.token'],
        });

        logger.log('Login', {
          password: 'hunter2',
          items: [{ token: 'a', id: 1 }],
        });

        expect(stdoutJson().params).toEqual({
          password: '[REDACTED]',
          items: [{ token: '[REDACTED]', id: 1 }],
        });
      });

      it('should still serialize headers, search params and form data', () => {
        const logger = new ConsoleLogger({
          json: true,
          redact: ['authorization', 'token', 'password'],
        });
        const form = new FormData();
        form.append('password', 'hunter2');

        logger.log('Request', {
          headers: new Headers({ authorization: 'Bearer abc' }),
          query: new URLSearchParams('token=xyz'),
          form,
          id: 1,
        });

        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(stdoutJson().params).toEqual({
          headers: {},
          query: {},
          form: {},
          id: 1,
        });
        expect(output).not.toContain('Bearer abc');
        expect(output).not.toContain('xyz');
        expect(output).not.toContain('hunter2');
      });

      it('should mask the credentials and search params of a url', () => {
        const logger = new ConsoleLogger({
          json: true,
          redact: ['token', 'password'],
        });

        logger.log('Callback', {
          url: new URL('https://admin:hunter2@example.com/cb?token=xyz&page=1'),
        });

        expect(stdoutJson().params).toEqual({
          url: 'https://admin:%5BREDACTED%5D@example.com/cb?token=%5BREDACTED%5D&page=1',
        });
      });

      it('should mask flattened params', () => {
        const logger = new ConsoleLogger({
          json: true,
          flattenParams: true,
          redact: ['password'],
        });

        logger.log('Login', { password: 'hunter2', userId: 1 });

        expect(stdoutJson()).toMatchObject({
          password: '[REDACTED]',
          userId: 1,
        });
      });

      it('should not spread the censor string as character indices when flattened params fail redaction', () => {
        const logger = new ConsoleLogger({
          json: true,
          flattenParams: true,
          redact: ['password'],
        });
        const broken = {
          get password(): string {
            throw new Error('getter');
          },
        };

        logger.log('Login', { user: broken });

        const record = stdoutJson();
        expect(record.params).toBe('[REDACTED]');
        expect(record['0']).toBeUndefined();
      });

      it('should mask the structured error and its cause', () => {
        const logger = new ConsoleLogger({ json: true, redact: ['token'] });
        const cause = Object.assign(new Error('Unauthorized'), {
          token: 'abc',
        });
        const error = Object.assign(new Error('Sync failed', { cause }), {
          token: 'def',
          code: 'E_SYNC',
        });

        logger.error('Job failed', error);

        const record = stderrJson();
        expect(record.error).toMatchObject({
          message: 'Sync failed',
          token: '[REDACTED]',
          code: 'E_SYNC',
          cause: { message: 'Unauthorized', token: '[REDACTED]' },
        });
        expect(error.token).toBe('def');
        expect(cause.token).toBe('abc');
      });

      it('should mask the entries of a Map', () => {
        const logger = new ConsoleLogger({ json: true, redact: ['password'] });

        logger.log('Users', {
          users: new Map([['john', { password: 'hunter2' }]]),
        });

        const output = processStdoutWriteSpy.mock.calls[0][0];
        expect(output).toContain('[REDACTED]');
        expect(output).not.toContain('hunter2');
      });

      it('should mask circular params', () => {
        const logger = new ConsoleLogger({ json: true, redact: ['password'] });
        const payload: any = { password: 'hunter2' };
        payload.self = payload;

        logger.log('Payload', payload);

        // The params object is a copy of the payload, so the cycle starts
        // one level down.
        expect(stdoutJson().params).toEqual({
          password: '[REDACTED]',
          self: { password: '[REDACTED]', self: '[Circular]' },
        });
      });

      it('should use a custom censor', () => {
        const logger = new ConsoleLogger({
          json: true,
          redact: { paths: ['password'], censor: '***' },
        });

        logger.log('Login', { password: 'hunter2' });

        expect(stdoutJson().params).toEqual({ password: '***' });
      });

      it('should not mask the message, context or stack', () => {
        const logger = new ConsoleLogger('password', {
          json: true,
          redact: ['password', 'message', 'context', 'stack'],
        });

        logger.error('password reset failed', 'Error: x\n    at y (z.ts:1:1)');

        expect(stderrJson()).toMatchObject({
          message: 'password reset failed',
          context: 'password',
          stack: 'Error: x\n    at y (z.ts:1:1)',
        });
      });
    });

    it('should not mutate the logged values', () => {
      const logger = new ConsoleLogger({ json: true, redact: ['password'] });
      const params = { user: { password: 'hunter2' } };

      logger.log('Login', params);

      expect(params.user.password).toBe('hunter2');
    });

    it('should not traverse the values when the option is not set', () => {
      const logger = new ConsoleLogger({ json: true });
      const params = { password: 'hunter2' };

      expect(logger['redact'](params)).toBe(params);
      logger.log('Login', params);
      expect(stdoutJson().params).toEqual({ password: 'hunter2' });
    });
  });

  describe('NEST_LOG_LEVEL environment variable', () => {
    let processStdoutWriteSpy: ReturnType<typeof vi.fn>;
    let processStderrWriteSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processStdoutWriteSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      processStderrWriteSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      processStdoutWriteSpy.mockRestore();
      processStderrWriteSpy.mockRestore();
    });

    const enabledLevels = (logger: ConsoleLogger) =>
      (
        ['verbose', 'debug', 'log', 'warn', 'error', 'fatal'] as LogLevel[]
      ).filter(level => logger.isLevelEnabled(level));

    it('should enable the given level and the levels above it', () => {
      vi.stubEnv('NEST_LOG_LEVEL', 'warn');

      expect(enabledLevels(new ConsoleLogger())).toEqual([
        'warn',
        'error',
        'fatal',
      ]);
    });

    it('should accept the "filterLogLevels" formats, in any case', () => {
      vi.stubEnv('NEST_LOG_LEVEL', '>=DEBUG');
      expect(enabledLevels(new ConsoleLogger())).toEqual([
        'debug',
        'log',
        'warn',
        'error',
        'fatal',
      ]);

      vi.stubEnv('NEST_LOG_LEVEL', '>log');
      expect(enabledLevels(new ConsoleLogger())).toEqual([
        'warn',
        'error',
        'fatal',
      ]);

      vi.stubEnv('NEST_LOG_LEVEL', 'verbose, error');
      expect(enabledLevels(new ConsoleLogger())).toEqual([
        'verbose',
        'error',
        'fatal',
      ]);
    });

    it('should disable every level for ">fatal"', () => {
      vi.stubEnv('NEST_LOG_LEVEL', '>fatal');
      const logger = new ConsoleLogger();

      logger.fatal('hidden');

      expect(enabledLevels(logger)).toEqual([]);
      expect(processStderrWriteSpy).not.toHaveBeenCalled();
    });

    it('should filter the output of a logger created without levels', () => {
      vi.stubEnv('NEST_LOG_LEVEL', 'error');
      const logger = new ConsoleLogger('Ctx');

      logger.log('hidden');
      logger.warn('hidden');
      logger.error('shown');

      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
      expect(processStderrWriteSpy).toHaveBeenCalledOnce();
      expect(processStderrWriteSpy.mock.calls[0][0]).toContain('shown');
    });

    it('should apply to "Logger" instances using the default logger', () => {
      vi.stubEnv('NEST_LOG_LEVEL', 'warn');
      const logger = new Logger('Ctx');

      logger.log('hidden');
      logger.warn('shown');

      expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
      expect(processStdoutWriteSpy.mock.calls[0][0]).toContain('shown');
    });

    it('should be read on the first level check, not in the constructor', () => {
      const logger = new ConsoleLogger();
      vi.stubEnv('NEST_LOG_LEVEL', 'error');

      expect(enabledLevels(logger)).toEqual(['error', 'fatal']);
    });

    it('should be ignored when levels are passed explicitly', () => {
      vi.stubEnv('NEST_LOG_LEVEL', 'error');

      const logger = new ConsoleLogger({ logLevels: ['log'] });

      expect(logger.isLevelEnabled('log')).toBe(true);
    });

    it('should be ignored once levels are set with "setLogLevels"', () => {
      vi.stubEnv('NEST_LOG_LEVEL', 'error');
      const logger = new ConsoleLogger();

      logger.setLogLevels(['debug']);

      expect(logger.isLevelEnabled('debug')).toBe(true);
    });

    it('should enable every level when it is empty', () => {
      vi.stubEnv('NEST_LOG_LEVEL', ' ');

      expect(enabledLevels(new ConsoleLogger())).toHaveLength(6);
      expect(processStdoutWriteSpy).not.toHaveBeenCalled();
    });

    describe('when the value is invalid', () => {
      it.each(['warning', 'warn,info', 'warn,', '>=info', '>=warn,error'])(
        'should warn and enable every level for "%s"',
        value => {
          vi.stubEnv('NEST_LOG_LEVEL', value);
          const logger = new ConsoleLogger('Ctx');

          expect(enabledLevels(logger)).toHaveLength(6);
          expect(processStdoutWriteSpy).toHaveBeenCalledOnce();
          const output = processStdoutWriteSpy.mock.calls[0][0];
          expect(output).toContain('WARN');
          expect(output).toContain('[ConsoleLogger]');
          expect(output).toContain(`Invalid NEST_LOG_LEVEL value "${value}"`);
        },
      );

      it('should warn only once for the same value', () => {
        vi.stubEnv('NEST_LOG_LEVEL', 'loud');

        new ConsoleLogger().log('first');
        new ConsoleLogger().log('second');
        new Logger('Ctx').log('third');

        const warnings = processStdoutWriteSpy.mock.calls.filter(([output]) =>
          String(output).includes('Invalid NEST_LOG_LEVEL'),
        );
        expect(warnings).toHaveLength(1);
        expect(processStdoutWriteSpy).toHaveBeenCalledTimes(4);
      });

      it('should print the warning in json mode for a json logger', () => {
        vi.stubEnv('NEST_LOG_LEVEL', 'quiet');

        new ConsoleLogger({ json: true }).log('message');

        const warning = JSON.parse(processStdoutWriteSpy.mock.calls[0][0]);
        expect(warning).toMatchObject({
          level: 'warn',
          context: 'ConsoleLogger',
        });
      });
    });
  });
});

function convertInspectToJSON(inspectOutput: string) {
  const jsonLikeString = inspectOutput
    .replace(/'([^']+)'/g, '"$1"') // single-quoted strings
    .replace(/([a-zA-Z0-9_]+):/g, '"$1":') // unquoted object keys
    .replace(/\bundefined\b/g, 'null')
    .replace(/\[Function(: [^\]]+)?\]/g, '"[Function]"')
    .replace(/\[Circular\]/g, '"[Circular]"');

  try {
    return JSON.parse(jsonLikeString);
  } catch (error) {
    console.error('Error parsing the modified inspect output:', error);
    throw error;
  }
}

/**
 * A 'SuppressedError' (thrown by 'using' declarations), or an error of the
 * same shape where Node.js does not have the class (before v24).
 */
function createSuppressedError(error: unknown, suppressed: unknown): Error {
  const SuppressedErrorType = (globalThis as any).SuppressedError;
  if (SuppressedErrorType) {
    return new SuppressedErrorType(error, suppressed);
  }
  const suppressedError = new Error('An error was suppressed during disposal');
  suppressedError.name = 'SuppressedError';
  for (const [key, value] of Object.entries({ error, suppressed })) {
    Object.defineProperty(suppressedError, key, {
      value,
      writable: true,
      configurable: true,
    });
  }
  return suppressedError;
}
