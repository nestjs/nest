import { toNumericOption } from '../../utils/numeric-option.utils.js';

describe('toNumericOption', () => {
  it('should return a numeric string as a number', () => {
    expect(toNumericOption('3')).toBe(3);
    expect(toNumericOption(' 1000 ')).toBe(1000);
    expect(toNumericOption('-1')).toBe(-1);
  });

  it('should return other values unchanged', () => {
    expect(toNumericOption(5)).toBe(5);
    expect(toNumericOption(undefined)).toBeUndefined();
    expect(toNumericOption('')).toBe('');
    expect(toNumericOption('abc')).toBe('abc');
    expect(toNumericOption('Infinity')).toBe('Infinity');
  });
});
