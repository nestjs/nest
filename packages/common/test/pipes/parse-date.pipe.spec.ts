import { OPTIONAL_DEPS_METADATA } from '../../constants.js';
import { BadRequestException } from '../../exceptions/index.js';
import { ParseDatePipe } from '../../pipes/parse-date.pipe.js';

describe('ParseDatePipe', () => {
  let target: ParseDatePipe;

  beforeEach(() => {
    target = new ParseDatePipe();
  });

  describe('transform', () => {
    describe('when validation passes', () => {
      it('should return a valid date object', () => {
        const date = new Date().toISOString();

        const transformedDate = target.transform(date)!;
        expect(transformedDate).toBeInstanceOf(Date);
        expect(transformedDate.toISOString()).toBe(date);

        const asNumber = transformedDate.getTime();
        const transformedNumber = target.transform(asNumber)!;
        expect(transformedNumber).toBeInstanceOf(Date);
        expect(transformedNumber.getTime()).toBe(asNumber);
      });

      it('should parse zero timestamp as a valid date', () => {
        const transformedDate = target.transform(0)!;

        expect(transformedDate).toBeInstanceOf(Date);
        expect(transformedDate.getTime()).toBe(0);
      });

      it('should not throw an error if the value is undefined/null and optional is true', () => {
        const target = new ParseDatePipe({ optional: true });
        const value = target.transform(undefined);
        expect(value).toBe(undefined);
      });
    });
    describe('when default value is provided', () => {
      it('should return the default value if the value is undefined/null', () => {
        const defaultValue = new Date();
        const target = new ParseDatePipe({
          optional: true,
          default: () => defaultValue,
        });
        const value = target.transform(undefined);
        expect(value).toBe(defaultValue);
      });

      it('should return the default value without requiring "optional"', () => {
        const defaultValue = new Date();
        const target = new ParseDatePipe({ default: () => defaultValue });

        expect(target.transform(undefined)).toBe(defaultValue);
        expect(target.transform(null)).toBe(defaultValue);
      });

      it('should throw for an empty string even when a default value is provided', () => {
        const defaultValue = new Date();
        const target = new ParseDatePipe({ default: () => defaultValue });

        expect(() => target.transform('')).toThrow(BadRequestException);
      });

      it('should throw for an empty string when both "optional" and a default value are provided', () => {
        const defaultValue = new Date();
        const target = new ParseDatePipe({
          optional: true,
          default: () => defaultValue,
        });

        expect(() => target.transform('')).toThrow(BadRequestException);
      });

      it('should not fall back to the default value for an invalid value', () => {
        const defaultValue = new Date();
        const target = new ParseDatePipe({ default: () => defaultValue });

        expect(() => target.transform('123abc')).toThrow(BadRequestException);
      });
    });
    describe('when validation fails', () => {
      it('should throw an error', () => {
        expect(() => target.transform('123abc')).toThrow(BadRequestException);
      });

      it('should throw for a day past the end of its month', () => {
        for (const value of [
          '2024-02-30',
          '2023-02-29',
          '2024-04-31',
          '2100-02-29',
          '2024-02-30T10:00:00Z',
          '2024-06-31T10:00:00+09:00',
          '+002024-02-30',
          '2024/02/30',
          '2023/02/29',
          '2024/04/31',
          '2024.02.30',
          '02/30/2024',
          '02/29/2023',
          '04/31/2024',
          '2/30/2024',
          '2024/2/30',
          '2024-2-30',
          '4.31.2024',
          'Feb 30, 2024',
          'feb 30 2024',
          'February 30 2024',
          'Feb 29, 2023',
          'Apr 31 2024 10:00',
          'Sept 31 2024',
          '30 Feb 2024',
          '30-Feb-2024',
          '2024-Feb-30',
          'Fri Feb 30 2024 10:00:00 GMT+0300',
          'Thu, 30 Feb 2024 10:00:00 GMT',
          '2024 02 30',
          '02 30 2024',
          '2024,02,30',
          '02, 30, 2024',
          'Fri 02/30/2024',
          'Fri, 2024-02-30',
          'Friday 2024/04/31',
          'Feb.30.2024',
          'Feb,30,2024',
          '30.Feb.2024',
          '2024.Feb.30',
          'Thu 2024 sept 31',
          'Thu 2023 Feb 29',
          'Fri, 2024 Feb 30',
          'Friday 2024-Feb-30',
          'Sun 2024 Sep 31 10:00',
          'Sun 2024 Feb 30 10:00:00 GMT+0300',
          'Thursday 2024.Apr.31',
          'Wed 2100 Feb 29',
        ]) {
          expect(() => target.transform(value)).toThrow(BadRequestException);
        }
      });

      it('should accept the last day of each month', () => {
        for (const value of [
          '2024-02-29',
          '2000-02-29',
          '2023-02-28',
          '2024-04-30',
          '2024-12-31T23:59:59Z',
          '2024/02/29',
          '2023/02/28',
          '2024/04/30',
          '2024.02.29',
          '02/29/2024',
          '02/28/2023',
          '2/29/2024',
          '2024/2/29',
          '2024-4-30',
          'Feb 29, 2024',
          'February 29 2024',
          'Feb 28, 2023',
          'Apr 30 2024 10:00',
          'Sept 30 2024',
          'Dec 31, 2024',
          '29 Feb 2024',
          '2024-Feb-29',
          'Thu Feb 29 2024 10:00:00 GMT+0300',
          'Thu, 29 Feb 2024 10:00:00 GMT',
          '2024 02 29',
          '02 29 2024',
          '2024,04,30',
          '02, 29, 2024',
          'Thu 02/29/2024',
          'Thu, 2024-02-29',
          'Tuesday 2024/04/30',
          'Feb.29.2024',
          'Feb,29,2024',
          '29.Feb.2024',
          '2024.Feb.29',
          'Thu 2024 Sept 30',
          'Thu 2024 Feb 29',
          'Friday 2024-Feb-29',
          'Fri, 2024 Feb 29',
          'Sun 2024 Sep 30 10:00',
          'Sun 2024 Feb 29 10:00:00 GMT+0300',
          'Thursday 2024.Apr.30',
          'Wed 2000 Feb 29',
          'Tue, 2024 02 29',
          'Tue, 2024/02/29',
        ]) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });

      it('should throw for a day past the end of its month with a two-digit year', () => {
        for (const value of [
          '4/31/24',
          '02/30/24',
          '2/29/23',
          '2/29/49',
          '04-31-24',
          '4.31.24',
          '4/31/24 10:00 PM',
          'Apr 31, 24',
          'Feb 29 23',
          '31-Apr-24',
          '30 Feb 24',
          '04 31 24',
          'Fri 2/30/24',
        ]) {
          expect(() => target.transform(value)).toThrow(BadRequestException);
        }
      });

      it('should accept the last day of each month with a two-digit year', () => {
        for (const value of [
          '4/30/24',
          '2/29/24',
          '2/29/00',
          '2/29/96',
          '12/31/99',
          '4/30/24 10:00 PM',
          'Feb 29, 24',
          '29-Feb-24',
          'Feb 29 10:00 2024',
          '29 Feb 10:00 2024',
          '04 30 24',
          'Thu 2/29/24',
        ]) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });

      it('should accept a two-digit year in front of a month name', () => {
        for (const value of [
          '99-Jan-20',
          '99 Jan 20',
          '99, Jan, 20',
          '99.Jan.20',
          '50-Feb-27',
        ]) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });

      it('should throw for a day past its month end in a month-name date without a year', () => {
        for (const value of [
          'Feb 30',
          '30 Feb',
          'Feb-30',
          '30-Feb',
          'Thu Feb 30',
          'Sep 31',
          'Feb,30',
          'Feb.30',
          'Thu, Feb 30',
          // As in `new Date()`, the year of such a date is 2001, not a leap year
          'Feb 29',
        ]) {
          expect(() => target.transform(value)).toThrow(BadRequestException);
        }
      });

      it('should accept the last day of each month in a month-name date without a year', () => {
        for (const value of [
          'Feb 28',
          '28 Feb',
          '30 Mar',
          'Apr 30',
          'Feb,28',
          '28.Feb',
          'Feb 28 10:00',
        ]) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });

      it('should read a day-first date with a long month name', () => {
        const letters = 'a'.repeat(200_000);

        expect(() => target.transform(`30 Feb${letters} 2024`)).toThrow(
          BadRequestException,
        );
        // No month-name pattern reads it: the year follows the letters
        const value = `1 Jan${letters}2024`;
        expect(target.transform(value)).toEqual(new Date(value));
      });

      it('should throw for a day past the end of its month after a time', () => {
        for (const value of [
          '10:00 2024-02-30',
          '10:00:30 2024/04/31',
          '10:00:00.123 2024-02-30',
          '12:00 02/30/2024',
          '1:5 4.31.2024',
          '10:00 Feb 30 2024',
          '10:00 PM Feb 30, 2024',
          '10:00 30 Feb 2024',
          '10:00 2024 Feb 30',
          '10:00 Feb 30',
          '10:00 2/30',
          'Thu 10:00 Feb 30 2024',
          'Thursday, 10:00 2024-02-30',
        ]) {
          expect(() => target.transform(value)).toThrow(BadRequestException);
        }
      });

      it('should accept the last day of its month after a time', () => {
        for (const value of [
          '10:00 2024-02-29',
          '12:00 02/29/2024',
          '10:00 PM Apr 30, 2024',
          'Thu 10:00 Feb 29 2024',
          '10:00 2/28',
        ]) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });

      it('should throw for a day past its month end in a numeric date without a year', () => {
        for (const value of [
          '2/30',
          '02/30',
          '02-30',
          '2.30',
          '4/31',
          'Fri 2/30',
          // As in `new Date()`, the year of such a date is 2001, not a leap year
          '2/29',
        ]) {
          expect(() => target.transform(value)).toThrow(BadRequestException);
        }
      });

      it('should accept the last day of each month in a numeric date without a year', () => {
        for (const value of ['2/28', '02-28', '4/30', '12/31', '2/28 10:00']) {
          expect(target.transform(value)).toEqual(new Date(value));
        }
      });
    });
    describe('when empty value', () => {
      it('should throw an error', () => {
        expect(() => target.transform('')).toThrow(BadRequestException);
      });

      it('should throw an error even when "optional" is true', () => {
        const target = new ParseDatePipe({ optional: true });
        expect(() => target.transform('')).toThrow(BadRequestException);
      });
    });
  });

  describe('dependency injection', () => {
    it('should mark the options argument as optional', () => {
      // Without this metadata the injector cannot instantiate the pipe when it
      // is passed by class, e.g. `@Query('date', ParseDatePipe)`.
      const metadata = Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        ParseDatePipe,
      );
      expect(metadata).toEqual([0]);
    });

    it('should fall back to the default options when none are injected', () => {
      const target = new ParseDatePipe(undefined as any);
      expect(() => target.transform('')).toThrow(BadRequestException);
    });
  });
});
