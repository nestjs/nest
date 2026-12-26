import { LOG_LEVELS, LogLevel } from '../log-levels.constant.js';
import { isLogLevel } from './is-log-level.util.js';

/**
 * Parses a log level expression into the list of log levels it stands for.
 *
 * Supported formats (case-insensitive, spaces are ignored):
 * - `''` (or no argument): every log level
 * - `'warn'`: that single level
 * - `'warn,error'`: a list of levels (empty items, as in `'warn,'`, are ignored)
 * - `'>warn'` / `'>=warn'`: every level above (or from) the given one
 *
 * @throws Error when the expression contains an unknown log level
 *
 * @publicApi
 */
export function filterLogLevels(parseableString = ''): LogLevel[] {
  const sanitizedString = parseableString.replaceAll(' ', '').toLowerCase();

  if (sanitizedString[0] === '>') {
    const orEqual = sanitizedString[1] === '=';

    const logLevelIndex = (LOG_LEVELS as string[]).indexOf(
      sanitizedString.substring(orEqual ? 2 : 1),
    );

    if (logLevelIndex === -1) {
      throw new Error(`parse error (unknown log level): ${sanitizedString}`);
    }

    return LOG_LEVELS.slice(orEqual ? logLevelIndex : logLevelIndex + 1);
  }

  if (sanitizedString === '') {
    return LOG_LEVELS;
  }

  const levels = sanitizedString.split(',').filter(level => level !== '');
  const unknownLevel = levels.find(level => !isLogLevel(level));
  if (unknownLevel !== undefined) {
    throw new Error(`parse error (unknown log level): ${unknownLevel}`);
  }

  return levels as LogLevel[];
}
