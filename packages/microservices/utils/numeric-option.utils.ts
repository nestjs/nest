/**
 * Options read from configuration (for example, with
 * `ConfigService.get<number>()`) are strings when they come from environment
 * variables. A numeric string is returned as a number, so that a reconnect
 * limit or delay has the same effect as its numeric value. All other values
 * are returned unchanged.
 */
export function toNumericOption<T>(value: T): T | number {
  if (typeof value === 'string' && value.trim() !== '') {
    const numericValue = Number(value);
    if (Number.isFinite(numericValue)) {
      return numericValue;
    }
  }
  return value;
}
