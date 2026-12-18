import { Injectable } from '../decorators/core/injectable.decorator.js';
import { Optional } from '../decorators/core/optional.decorator.js';
import { HttpStatus } from '../enums/http-status.enum.js';
import { PipeTransform } from '../interfaces/features/pipe-transform.interface.js';
import {
  ErrorHttpStatusCode,
  HttpErrorByCode,
} from '../utils/http-error-by-code.util.js';
import { isNil, isNumber, isString } from '../utils/shared.utils.js';

/**
 * @publicApi
 */
export interface ParseDatePipeOptions {
  /**
   * If true, the pipe will return null or undefined if the value is not provided
   * @default false
   */
  optional?: boolean;
  /**
   * A factory whose result is returned when the value is `null` or `undefined`,
   * regardless of `optional`
   */
  default?: () => Date;
  /**
   * The HTTP status code to be used in the response when the validation fails.
   */
  errorHttpStatusCode?: ErrorHttpStatusCode;
  /**
   * A factory function that returns an exception object to be thrown
   * if validation fails.
   * @param error Error message
   * @returns The exception object
   */
  exceptionFactory?: (error: string) => any;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_NAMES = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
// As in `new Date()`, the parts of a date may be separated by any run of
// spaces, commas, dots, slashes and dashes ("2024 02 30", "02,30,2024",
// "Feb.30.2024"), and a numeric date may follow a weekday ("Fri 02/30/2024").
const NAMED_MONTH_DATE_PATTERNS = [
  // "Feb 30, 2024", "Thu Feb 30 2024 10:00:00 GMT+0300", "Feb-30-2024",
  // "Feb 30, 24", "Feb 30", "Thu Feb 30"
  /^\s*(?:[a-z]+,?\s+)?(?<month>[a-z]{3,})\.?[\s,./-]+(?<day>\d{1,2})(?:(?:[\s,./-]+)(?<year>\d{4}|\d{2}(?!:))(?!\d)|(?![\s\S]*\d))/i,
  // "30 Feb 2024", "Thu, 30 Feb 2024 10:00:00 GMT", "30-Feb-2024", "30-Feb-24",
  // "30 Feb". The month runs to its last letter: a shorter one would have the
  // rest of the value scanned for a digit once per letter
  /^\s*(?:[a-z]+,?\s+)?(?<day>\d{1,2})[\s,./-]+(?<month>[a-z]{3,})(?![a-z])\.?(?:(?:[\s,./-]+)(?<year>\d{4}|\d{2}(?!:))(?!\d)|(?![\s\S]*\d))/i,
  // "2024 Feb 30", "2024-Feb-30", "Fri, 2024-Feb-30"
  /^\s*(?:[a-z]+,?\s+)?(?<year>\d{4})[\s,./-]+(?<month>[a-z]{3,})\.?[\s,./-]+(?<day>\d{1,2})(?!\d)/i,
];
// "2024-02-30", "2024 02 30", "Fri, 2024/02/30", "+002024-02-30"
const YEAR_FIRST_DATE_PATTERN =
  /^\s*(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?([+-]\d{6}|\d{4})[\s,./-]+(\d{1,2})[\s,./-]+(\d{1,2})(?!\d)/i;
// "02/30/2024", "02,30,2024", "Fri 02/30/2024", "2.30.24", "2/30"
const MONTH_FIRST_DATE_PATTERN =
  /^\s*(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?(\d{1,2})[\s,./-]+(\d{1,2})(?:[\s,./-]+(\d{4}|\d{2}(?!:))(?!\d)|(?![\s\S]*\d))/i;

// A time before the date ("10:00 2024-02-30", "Thu 10:00:30 PM Feb 30 2024")
// is read by `new Date()` as the time of that date, so it is left out
// before the date is read. A weekday before the time is kept.
const LEADING_TIME_PATTERN =
  /^(\s*(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+)?)\d{1,2}:\d{1,2}(?::\d{1,2}(?:\.\d+)?)?(?:\s*[ap]m)?\s+/i;

/**
 * Reads a year as `new Date()` does, where a two-digit year below 50 is in
 * the 2000s ("2/29/24" is in 2024) and any other in the 1900s. Two digits
 * followed by ":" are the hour of a time ("Feb 29 10:00 2024"), not a year.
 */
function toFullYear(year: string): number {
  const value = Number(year);
  if (year.length !== 2) {
    return value;
  }
  return value < 50 ? 2000 + value : 1900 + value;
}

/**
 * @publicApi
 */
@Injectable()
export class ParseDatePipe implements PipeTransform {
  protected exceptionFactory: (error: string) => any;

  constructor(
    @Optional() protected readonly options: ParseDatePipeOptions = {},
  ) {
    const { exceptionFactory, errorHttpStatusCode = HttpStatus.BAD_REQUEST } =
      options;

    this.exceptionFactory =
      exceptionFactory ||
      (error => new HttpErrorByCode[errorHttpStatusCode](error));
  }

  /**
   * Method that accesses and performs optional transformation on argument for
   * in-flight requests.
   *
   * @param value currently processed route argument
   * @param metadata contains metadata about the currently processed route argument
   */
  transform(value: unknown): Date | null | undefined {
    if (isNil(value)) {
      // `default` applies to nil values whether or not `optional` is set.
      if (this.options.default) {
        return this.options.default();
      }
      if (this.options.optional) {
        return value;
      }
    }

    if (isNil(value) || value === '') {
      throw this.exceptionFactory('Validation failed (no Date provided)');
    }

    const transformedValue =
      isString(value) || isNumber(value) || value instanceof Date
        ? new Date(value)
        : new Date(NaN);

    if (
      isNaN(transformedValue.getTime()) ||
      (isString(value) && this.hasDayPastMonthEnd(value))
    ) {
      throw this.exceptionFactory('Validation failed (invalid date format)');
    }

    return transformedValue;
  }

  /**
   * `new Date()` rolls a day past the end of its month into the next month
   * ("2024-02-30" becomes March 1), so date strings are checked against
   * the length of their month.
   */
  protected hasDayPastMonthEnd(value: string): boolean {
    value = value.replace(LEADING_TIME_PATTERN, '$1');

    let year: number;
    let month: number;
    let day: number;

    const isoMatch = YEAR_FIRST_DATE_PATTERN.exec(value);
    if (isoMatch) {
      year = Number(isoMatch[1]);
      month = Number(isoMatch[2]);
      day = Number(isoMatch[3]);
    } else {
      const usMatch = MONTH_FIRST_DATE_PATTERN.exec(value);
      if (usMatch) {
        month = Number(usMatch[1]);
        day = Number(usMatch[2]);
        // As in `new Date()`, a date without a year is in 2001
        year = usMatch[3] === undefined ? 2001 : toFullYear(usMatch[3]);
      } else {
        const namedMatch = this.matchNamedMonthDate(value);
        if (!namedMatch) {
          return false;
        }
        [year, month, day] = namedMatch;
      }
    }

    // `new Date()` doesn't read a number above 31 as a day ("99-Jan-20" is
    // January 20, 1999), so such a reading is left to it
    if (day > 31) {
      return false;
    }
    const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const daysInMonth =
      month === 2 && isLeapYear ? 29 : DAYS_IN_MONTH[month - 1];
    return daysInMonth !== undefined && day > daysInMonth;
  }

  /**
   * Reads the year, month and day of a date whose month is a name ("Feb 30,
   * 2024", "30 Feb 2024", "2024-Feb-30"), optionally after a weekday ("Thu,
   * 30 Feb 2024 10:00:00 GMT", "Fri, 2024-Feb-30"). The year may be missing
   * ("Feb 30") as long as no digit follows the day, so that a time in between
   * ("Feb 29 10:00 2024") is left to `new Date()`. As in `new Date()`, a month
   * is named by its first three letters and a date without a year is in 2001.
   */
  private matchNamedMonthDate(
    value: string,
  ): [year: number, month: number, day: number] | undefined {
    for (const pattern of NAMED_MONTH_DATE_PATTERNS) {
      const groups = pattern.exec(value)?.groups;
      if (!groups) {
        continue;
      }
      const month =
        MONTH_NAMES.indexOf(groups.month.slice(0, 3).toLowerCase()) + 1;
      if (month > 0) {
        // As in `new Date()`, a date without a year is in 2001
        return [
          groups.year === undefined ? 2001 : toFullYear(groups.year),
          month,
          Number(groups.day),
        ];
      }
    }
    return undefined;
  }
}
