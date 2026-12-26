import { filterLogLevels } from '../../../services/utils/filter-log-levels.util.js';

describe('filterLogLevels', () => {
  it('should correctly parse an exclusive range', () => {
    const returned = filterLogLevels('>warn');
    expect(returned).toEqual(['error', 'fatal']);
  });

  it('should correctly parse an inclusive range', () => {
    const returned = filterLogLevels('>=warn');
    expect(returned).toEqual(['warn', 'error', 'fatal']);
  });

  it('should correctly parse a string list', () => {
    const returned = filterLogLevels('verbose,warn,fatal');
    expect(returned).toEqual(['verbose', 'warn', 'fatal']);
  });

  it('should correctly parse a single log level', () => {
    const returned = filterLogLevels('debug');
    expect(returned).toEqual(['debug']);
  });

  it('should ignore case and spaces', () => {
    expect(filterLogLevels(' WARN , Error ')).toEqual(['warn', 'error']);
  });

  it('should ignore empty list items', () => {
    expect(filterLogLevels('warn,')).toEqual(['warn']);
    expect(filterLogLevels('warn,,error')).toEqual(['warn', 'error']);
  });

  it('should throw on an unknown single log level', () => {
    expect(() => filterLogLevels('warnn')).toThrow(
      'parse error (unknown log level): warnn',
    );
  });

  it('should throw on an unknown log level inside a list', () => {
    expect(() => filterLogLevels('warn,foo')).toThrow(
      'parse error (unknown log level): foo',
    );
  });

  it('should throw on an unknown log level in a range', () => {
    expect(() => filterLogLevels('>foo')).toThrow(
      'parse error (unknown log level): >foo',
    );
  });

  it('should return all otherwise', () => {
    const returned = filterLogLevels();
    expect(returned).toEqual([
      'verbose',
      'debug',
      'log',
      'warn',
      'error',
      'fatal',
    ]);
  });
});
