import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsDefined,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { BadRequestException, HttpException } from '../../exceptions/index.js';
import { ArgumentMetadata } from '../../interfaces/features/pipe-transform.interface.js';
import { ParseArrayPipe } from '../../pipes/parse-array.pipe.js';

describe('ParseArrayPipe', () => {
  let target: ParseArrayPipe;

  describe('transform', () => {
    describe('when undefined value', () => {
      describe('and optional disabled', () => {
        it('should throw an exception', async () => {
          target = new ParseArrayPipe({ optional: false });

          return expect(
            target.transform(undefined, {} as ArgumentMetadata),
          ).rejects.toThrow(BadRequestException);
        });
      });
      describe('and optional enabled', () => {
        it('should return undefined', async () => {
          target = new ParseArrayPipe({ optional: true });

          expect(
            await target.transform(undefined, {} as ArgumentMetadata),
          ).toBeUndefined();
        });
      });
    });

    describe('when empty string', () => {
      describe('and optional disabled', () => {
        it('should parse to a single empty item', async () => {
          target = new ParseArrayPipe({ optional: false });

          expect(await target.transform('', {} as ArgumentMetadata)).toEqual([
            '',
          ]);
        });
      });
      describe('and optional enabled', () => {
        it('should parse to a single empty item', async () => {
          target = new ParseArrayPipe({ optional: true });

          expect(await target.transform('', {} as ArgumentMetadata)).toEqual([
            '',
          ]);
        });
      });
    });

    describe('when value is not parseable', () => {
      beforeEach(() => {
        target = new ParseArrayPipe();
      });
      it('should throw an exception (boolean)', async () => {
        return expect(
          target.transform(true, {} as ArgumentMetadata),
        ).rejects.toThrow(BadRequestException);
      });
      it('should throw an exception (number)', async () => {
        return expect(
          target.transform(3, {} as ArgumentMetadata),
        ).rejects.toThrow(BadRequestException);
      });
      it('should throw an exception (object)', async () => {
        return expect(
          target.transform({}, {} as ArgumentMetadata),
        ).rejects.toThrow(BadRequestException);
      });

      describe('and "optional" is enabled', () => {
        it('should throw an exception', async () => {
          const pipe = new ParseArrayPipe({
            optional: true,
            items: String,
            separator: ',',
          });
          return expect(
            pipe.transform({}, {} as ArgumentMetadata),
          ).rejects.toThrow(BadRequestException);
        });
      });
    });

    describe('when value is parseable (string)', () => {
      it('should parse an array based on the separator', async () => {
        target = new ParseArrayPipe();

        expect(
          await target.transform(
            '1,2.0,3,{},true,null,,',
            {} as ArgumentMetadata,
          ),
        ).toEqual(['1', '2.0', '3', '{}', 'true', 'null', '', '']);

        target = new ParseArrayPipe({ separator: '/' });

        expect(await target.transform('1/2/3', {} as ArgumentMetadata)).toEqual(
          ['1', '2', '3'],
        );

        target = new ParseArrayPipe({ separator: '.' });

        expect(await target.transform('1.2.3', {} as ArgumentMetadata)).toEqual(
          ['1', '2', '3'],
        );
      });

      describe('and type is specified', () => {
        it('should parse & validate the array', async () => {
          target = new ParseArrayPipe({ separator: '.', items: Number });

          expect(
            await target.transform('1.2.3', {} as ArgumentMetadata),
          ).toEqual([1, 2, 3]);

          target = new ParseArrayPipe({ separator: '.', items: Number });

          try {
            await target.transform('1.2.a.null.3', {} as ArgumentMetadata);
            throw null;
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual(
              '[2] item must be a number',
            );
          }

          target = new ParseArrayPipe({ separator: '.', items: Boolean });

          try {
            await target.transform('1.2.a.null.3', {} as ArgumentMetadata);
            throw null;
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual(
              '[0] item must be a boolean value',
            );
          }

          target = new ParseArrayPipe({
            separator: '.',
            items: Number,
            stopAtFirstError: false,
          });

          try {
            await target.transform('1.2.a.b.null.3', {} as ArgumentMetadata);
            throw null;
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual([
              '[2] item must be a number',
              '[3] item must be a number',
              '[4] item must be a number',
            ]);
          }
        });
      });
    });

    describe('when items type is determined', () => {
      class ArrItem {}

      it('should validate and transform each item', async () => {
        target = new ParseArrayPipe({
          items: ArrItem,
          forbidUnknownValues: false,
        });

        let items = await target.transform(
          [{}, {}, {}],
          {} as ArgumentMetadata,
        );
        items.forEach(item => {
          expect(item).toBeInstanceOf(ArrItem);
        });

        items = await target.transform('{},{},{}', {} as ArgumentMetadata);
        items.forEach(item => {
          expect(item).toBeInstanceOf(ArrItem);
        });

        target = new ParseArrayPipe({ items: Number });
        expect(
          await target.transform('1,2.0,3', {} as ArgumentMetadata),
        ).toEqual([1, 2, 3]);

        target = new ParseArrayPipe({ items: String });
        expect(
          await target.transform(
            '1,2.0,3,{},true,null,,',
            {} as ArgumentMetadata,
          ),
        ).toEqual(['1', '2.0', '3', '{}', 'true', 'null', '', '']);

        target = new ParseArrayPipe({ items: Boolean });
        expect(
          await target.transform('true,false', {} as ArgumentMetadata),
        ).toEqual([true, false]);
      });
      it('should reject items that are not numbers when items is Number', async () => {
        target = new ParseArrayPipe({ items: Number });

        for (const [value, index] of [
          ['1,true', 1],
          ['1,false', 1],
          ['1,[2]', 1],
          ['1, ,2', 1],
          ['1,Infinity', 1],
          ['1,-Infinity', 1],
          ['1,0x10', 1],
          ['1,0b11', 1],
          ['1,0o17', 1],
        ] as const) {
          await expect(
            target.transform(value, {} as ArgumentMetadata),
          ).rejects.toThrow(`[${index}] item must be a number`);
        }

        await expect(
          target.transform([1, true], {} as ArgumentMetadata),
        ).rejects.toThrow('[1] item must be a number');
      });
      it('should keep parsing numeric strings when items is Number', async () => {
        target = new ParseArrayPipe({ items: Number });

        expect(
          await target.transform(
            '1, 2,-3.5,1e3,01,+4,.5',
            {} as ArgumentMetadata,
          ),
        ).toEqual([1, 2, -3.5, 1000, 1, 4, 0.5]);
      });
      it('should reject an array nested in the array when items is Number', async () => {
        target = new ParseArrayPipe({ items: Number });

        for (const [value, index] of [
          [[[1]], 0],
          [[['2']], 0],
          [[[[3]]], 0],
          [[1, [2]], 1],
        ] as const) {
          await expect(
            target.transform(value, {} as ArgumentMetadata),
          ).rejects.toThrow(`[${index}] item must be a number`);
        }
      });
      it('should reject an array nested in the array when items is Boolean', async () => {
        target = new ParseArrayPipe({ items: Boolean });

        for (const [value, index] of [
          [[[true]], 0],
          [[['false']], 0],
          [[true, [false]], 1],
        ] as const) {
          await expect(
            target.transform(value, {} as ArgumentMetadata),
          ).rejects.toThrow(`[${index}] item must be a boolean value`);
        }
      });
      it('should reject an array or an object in the array when items is String', async () => {
        target = new ParseArrayPipe({ items: String });

        for (const [value, index] of [
          [[['a', 'b']], 0],
          [[['a', ['b', ['c']]]], 0],
          [['a', {}], 1],
          [['a', { b: 'c' }], 1],
        ] as const) {
          await expect(
            target.transform(value, {} as ArgumentMetadata),
          ).rejects.toThrow(`[${index}] item must be a string`);
        }
      });
      it('should still convert other items to strings when items is String', async () => {
        target = new ParseArrayPipe({ items: String });

        expect(
          await target.transform(['a', 1, true, null], {} as ArgumentMetadata),
        ).toEqual(['a', '1', 'true', 'null']);
      });
      it('should not parse a JSON string nested in the array when items is a class', async () => {
        class ArrItemWithProp {
          @IsNumber()
          number: number;
        }
        target = new ParseArrayPipe({ items: ArrItemWithProp });

        await expect(
          target.transform([['{"number":1}']], {} as ArgumentMetadata),
        ).rejects.toThrow(BadRequestException);
      });
      it('should reject items that are not objects when items is a class', async () => {
        class ArrItemAllOptional {
          @IsOptional()
          @IsNumber()
          number: number;
        }
        target = new ParseArrayPipe({ items: ArrItemAllOptional });

        for (const value of [[[{ number: 1 }]], [7], ['x'], '[{"number":1}]']) {
          await expect(
            target.transform(value, {} as ArgumentMetadata),
          ).rejects.toMatchObject({
            response: { message: ['Validation failed (object is expected)'] },
          });
        }
        const items = await target.transform(
          '{},{"number":1}',
          {} as ArgumentMetadata,
        );
        expect(items).toEqual([{}, { number: 1 }]);
        items.forEach(item => expect(item).toBeInstanceOf(ArrItemAllOptional));
      });
      it('should keep parsing the items of an array', async () => {
        target = new ParseArrayPipe({ items: Number });
        expect(
          await target.transform([1, '2', '3.5'], {} as ArgumentMetadata),
        ).toEqual([1, 2, 3.5]);

        target = new ParseArrayPipe({ items: Boolean });
        expect(
          await target.transform([true, 'false'], {} as ArgumentMetadata),
        ).toEqual([true, false]);
      });
      it('should stop validating at the first invalid item', async () => {
        class ArrItemWithProp {
          @IsDefined()
          number: number;
        }
        target = new ParseArrayPipe({ items: ArrItemWithProp });
        const transform = vi.spyOn(target['validationPipe'], 'transform');

        await expect(
          target.transform([{ number: 1 }, {}, {}, {}], {} as ArgumentMetadata),
        ).rejects.toThrow(BadRequestException);
        expect(transform).toHaveBeenCalledTimes(2);
      });
      it('should validate one item after the other', async () => {
        class ArrItem {}
        target = new ParseArrayPipe({
          items: ArrItem,
          forbidUnknownValues: false,
        });
        const transform = target['validationPipe'].transform;
        let pending = 0;
        let maxPending = 0;
        vi.spyOn(target['validationPipe'], 'transform').mockImplementation(
          async (...args) => {
            maxPending = Math.max(maxPending, ++pending);
            try {
              return await transform.apply(target['validationPipe'], args);
            } finally {
              pending--;
            }
          },
        );

        const items = await target.transform(
          [{}, {}, {}],
          {} as ArgumentMetadata,
        );
        expect(items).toHaveLength(3);
        items.forEach(item => expect(item).toBeInstanceOf(ArrItem));
        expect(maxPending).toBe(1);
      });
      it('should leave the input array unchanged', async () => {
        const input = ['1', '2'];
        target = new ParseArrayPipe({ items: Number });

        expect(await target.transform(input, {} as ArgumentMetadata)).toEqual([
          1, 2,
        ]);
        expect(input).toEqual(['1', '2']);
      });
      it('should close the gaps of a sparse array and leave the input unchanged', async () => {
        const input = ['1', '2', '3'];
        delete input[1];
        target = new ParseArrayPipe({ items: Number });

        const result = await target.transform(input, {} as ArgumentMetadata);
        expect(result).toEqual([1, 3]);
        expect(result).toHaveLength(2);
        expect(input).toHaveLength(3);
        expect(1 in input).toBe(false);
      });
      it('should close the gaps of a sparse array when not stopping at the first error', async () => {
        const input: string[] = [];
        input[1] = '9';
        target = new ParseArrayPipe({ items: Number, stopAtFirstError: false });

        expect(await target.transform(input, {} as ArgumentMetadata)).toEqual([
          9,
        ]);
      });
      it('should only visit the items of a sparse array, whatever its length', async () => {
        const input: string[] = [];
        input[2 ** 32 - 2] = '1';
        target = new ParseArrayPipe({ items: Number });

        expect(await target.transform(input, {} as ArgumentMetadata)).toEqual([
          1,
        ]);
      });
      describe('when "stopAtFirstError" is explicitly turned off', () => {
        it('should leave the input array unchanged after successful transformation', async () => {
          const input = ['1', '2'];
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
          });

          const transformed = await pipe.transform(
            input,
            {} as ArgumentMetadata,
          );

          expect(transformed).toEqual([1, 2]);
          expect(input).toEqual(['1', '2']);
        });

        it('should leave the input array unchanged when validation fails', async () => {
          const input = ['1', 'invalid', '3'];
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
          });

          const error = await pipe
            .transform(input, {} as ArgumentMetadata)
            .catch(err => err);

          expect(error).toBeInstanceOf(BadRequestException);
          expect(error.getResponse().message).toEqual([
            '[1] item must be a number',
          ]);
          expect(input).toEqual(['1', 'invalid', '3']);
        });

        it('should validate each item and concat errors', async () => {
          class ArrItemWithProp {
            @IsNumber()
            number: number;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemWithProp,
            stopAtFirstError: false,
          });
          try {
            await pipe.transform(
              [
                { number: '1' },
                { number: '1' },
                { number: 1 },
              ] as ArrItemWithProp[],
              {} as ArgumentMetadata,
            );
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual([
              '[0] number must be a number conforming to the specified constraints',
              '[1] number must be a number conforming to the specified constraints',
            ]);
          }
        });

        it('should rethrow an error thrown by a transformation', async () => {
          const error = Object.assign(new Error('lookup failed'), {
            code: 'ECONNREFUSED',
            address: '10.0.0.5',
          });
          class ArrItemWithTransform {
            @Transform(({ value }) => {
              if (value === 'unknown') {
                throw error;
              }
              return value;
            })
            @IsString()
            name: string;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemWithTransform,
            stopAtFirstError: false,
          });

          await expect(
            pipe.transform(
              [{ name: 1 }, { name: 'unknown' }] as any[],
              {} as ArgumentMetadata,
            ),
          ).rejects.toBe(error);
        });

        it('should rethrow a value that is not an Error thrown by a transformation', async () => {
          const thrown = { code: 'ECONNREFUSED', address: '10.0.0.5' };
          class ArrItemWithTransform {
            @Transform(({ value }) => {
              if (value === 'unknown') {
                throw thrown;
              }
              return value;
            })
            @IsString()
            name: string;
          }
          const exceptionFactory = vi.fn(
            (errors: any) => new BadRequestException(errors),
          );
          const pipe = new ParseArrayPipe({
            items: ArrItemWithTransform,
            stopAtFirstError: false,
            exceptionFactory,
          });

          await expect(
            pipe.transform(
              [{ name: 1 }, { name: 'unknown' }] as any[],
              {} as ArgumentMetadata,
            ),
          ).rejects.toBe(thrown);
          expect(exceptionFactory).toHaveBeenCalledTimes(1);
        });

        it('should rethrow a string rejected by an async constraint', async () => {
          @ValidatorConstraint({ name: 'isKnownName', async: true })
          class IsKnownName implements ValidatorConstraintInterface {
            async validate(value: string) {
              if (value === 'unknown') {
                throw 'lookup failed';
              }
              return true;
            }
          }
          class ArrItemWithConstraint {
            @Validate(IsKnownName)
            name: string;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemWithConstraint,
            stopAtFirstError: false,
          });

          await expect(
            pipe.transform(
              [{ name: 'known' }, { name: 'unknown' }] as any[],
              {} as ArgumentMetadata,
            ),
          ).rejects.toBe('lookup failed');
        });

        it('should reject an invalid item whose exception has no messages', async () => {
          class Role {
            @IsString()
            name: string;
          }
          class ArrItemWithNested {
            @ValidateNested()
            @Type(() => Role)
            role: Role;
          }
          // Reads only the constraints of the top-level properties, so an
          // item whose only error is nested gets an empty list
          const exceptionFactory = vi.fn(
            (errors: any[]) =>
              new BadRequestException(
                errors.flatMap(error =>
                  typeof error === 'string'
                    ? [error]
                    : Object.values(error.constraints ?? {}),
                ),
              ),
          );
          const pipe = new ParseArrayPipe({
            items: ArrItemWithNested,
            stopAtFirstError: false,
            exceptionFactory,
          });

          const error = await pipe
            .transform(
              [{ role: { name: 'user' } }, { role: { name: 1 } }] as any[],
              {} as ArgumentMetadata,
            )
            .catch(err => err);

          expect(error).toBeInstanceOf(BadRequestException);
          expect(exceptionFactory).toHaveBeenLastCalledWith([]);
        });

        it('should rethrow the rejection of an async constraint', async () => {
          const error = new Error('lookup failed');
          @ValidatorConstraint({ name: 'isKnown', async: true })
          class IsKnown implements ValidatorConstraintInterface {
            async validate(value: string) {
              if (value === 'unknown') {
                throw error;
              }
              return true;
            }
          }
          class ArrItemWithConstraint {
            @Validate(IsKnown)
            name: string;
          }
          const exceptionFactory = vi.fn(
            (errors: any) => new BadRequestException(errors),
          );
          const pipe = new ParseArrayPipe({
            items: ArrItemWithConstraint,
            stopAtFirstError: false,
            exceptionFactory,
          });

          await expect(
            pipe.transform(
              [{ name: 'known' }, { name: 'unknown' }] as any[],
              {} as ArgumentMetadata,
            ),
          ).rejects.toBe(error);
          expect(exceptionFactory).not.toHaveBeenCalled();
        });

        it('should rethrow such an error after "maxErrorMessagesLength" is reached', async () => {
          const error = new Error('lookup failed');
          class ArrItemWithTransform {
            @Transform(({ value }) => {
              if (value === 'unknown') {
                throw error;
              }
              return value;
            })
            @IsString()
            name: string;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemWithTransform,
            stopAtFirstError: false,
            maxErrorMessagesLength: 1,
          });

          await expect(
            pipe.transform(
              [{ name: 1 }, { name: 'unknown' }] as any[],
              {} as ArgumentMetadata,
            ),
          ).rejects.toBe(error);
        });

        describe('and a custom exception factory returns an Error that is not an HttpException', () => {
          // As an RpcException or a WsException: the message of a string,
          // or else the name of the class, and the error it was given.
          class ItemException extends Error {
            constructor(private readonly error: string | object) {
              super(typeof error === 'string' ? error : 'Item Exception');
            }
            getError() {
              return this.error;
            }
          }
          class ArrItemWithProp {
            @IsNumber()
            number: number;
          }

          it('should hand the message of every invalid item to the factory', async () => {
            const exceptionFactory = vi.fn((error: any) => new Error(error));
            const pipe = new ParseArrayPipe({
              items: Number,
              stopAtFirstError: false,
              exceptionFactory,
            });

            const error = await pipe
              .transform('a,1,b', {} as ArgumentMetadata)
              .catch(err => err);

            expect(error).toBeInstanceOf(Error);
            expect(exceptionFactory).toHaveBeenLastCalledWith([
              '[0] item must be a number',
              '[2] item must be a number',
            ]);
          });

          it('should hand the errors that an exception holds to the factory', async () => {
            const exceptionFactory = vi.fn(
              (error: any) => new ItemException(error),
            );
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              exceptionFactory,
            });

            const error = await pipe
              .transform(
                [{ number: 'a' }, { number: 1 }, { number: 'b' }] as any[],
                {} as ArgumentMetadata,
              )
              .catch(err => err);

            expect(error).toBeInstanceOf(ItemException);
            expect(error.getError()).toEqual([
              expect.stringMatching(/^\[0\] .*property number has failed/s),
              expect.stringMatching(/^\[2\] .*property number has failed/s),
            ]);
          });

          it('should collect the exceptions of an async exception factory', async () => {
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              exceptionFactory: async (error: any) => new ItemException(error),
            });

            const error = await pipe
              .transform(
                [{ number: 'a' }, { number: 'b' }] as any[],
                {} as ArgumentMetadata,
              )
              .catch(err => err);

            expect(error).toBeInstanceOf(ItemException);
            expect(error.getError()).toEqual([
              expect.stringMatching(/^\[0\] .*property number has failed/s),
              expect.stringMatching(/^\[1\] .*property number has failed/s),
            ]);
          });

          it('should still rethrow an error thrown by a transformation', async () => {
            const error = new Error('lookup failed');
            class ArrItemWithTransform {
              @Transform(({ value }) => {
                if (value === 'unknown') {
                  throw error;
                }
                return value;
              })
              @IsString()
              name: string;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemWithTransform,
              stopAtFirstError: false,
              exceptionFactory: (errors: any) => new ItemException(errors),
            });

            await expect(
              pipe.transform(
                [{ name: 1 }, { name: 'unknown' }] as any[],
                {} as ArgumentMetadata,
              ),
            ).rejects.toBe(error);
          });
        });

        describe('and a custom exception factory returns an HttpException whose response has no "message"', () => {
          class ArrItemWithProp {
            @IsNumber()
            number: number;
          }
          const items = [{ number: 'a' }, { number: 1 }, { number: 'b' }];

          it('should list the text of a string response', async () => {
            const pipe = new ParseArrayPipe({
              items: Number,
              stopAtFirstError: false,
              exceptionFactory: (error: any) =>
                new HttpException(
                  Array.isArray(error) ? error : `ids: ${error}`,
                  422,
                ),
            });

            const error = await pipe
              .transform('a,1,b', {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse()).toEqual([
              '[0] ids: item must be a number',
              '[2] ids: item must be a number',
            ]);
          });

          it('should list the error of the item when the response does not tell it', async () => {
            const pipe = new ParseArrayPipe({
              items: Number,
              stopAtFirstError: false,
              exceptionFactory: (error: any) =>
                new BadRequestException({
                  code: 'INVALID_IDS',
                  details: error,
                }),
            });

            const error = await pipe
              .transform('a,1,b', {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse().details).toEqual([
              '[0] item must be a number',
              '[2] item must be a number',
            ]);
          });

          it('should count the errors of a list against "maxErrorMessagesLength"', async () => {
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              maxErrorMessagesLength: 100,
              exceptionFactory: (errors: any) => new HttpException(errors, 422),
            });

            const error = await pipe
              .transform(items as any[], {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse()).toEqual([
              expect.stringMatching(/^\[0\] .*property number has failed/s),
              'Further validation errors were omitted',
            ]);
          });

          it('should list the error of the item when the response is an empty list', async () => {
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              exceptionFactory: (errors: any) =>
                new HttpException(
                  typeof errors[0] === 'string' ? errors : [],
                  422,
                ),
            });

            const error = await pipe
              .transform(items as any[], {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse()).toEqual([
              expect.stringMatching(/^\[0\] .*property number has failed/s),
              expect.stringMatching(/^\[2\] .*property number has failed/s),
            ]);
          });
        });

        it('should collect the errors without copying them for each item', async () => {
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
          });
          // Concatenating each item's error to the list copies every error
          // collected before it, 4,950 copies for 100 invalid items.
          const concat = vi.spyOn(Array.prototype, 'concat');
          let error: any;
          let copied: number;
          try {
            error = await pipe
              .transform(','.repeat(99), {} as ArgumentMetadata)
              .catch(err => err);
            copied = concat.mock.contexts.reduce(
              (total: number, array: unknown[]) => total + array.length,
              0,
            );
          } finally {
            concat.mockRestore();
          }

          expect(error).toBeInstanceOf(BadRequestException);
          expect(error.getResponse().message).toHaveLength(100);
          expect(copied).toBeLessThan(100);
        });

        class Contact {
          @IsString()
          @IsNotEmpty()
          firstName: string;

          @IsString()
          @IsNotEmpty()
          lastName: string;

          @IsString()
          @IsNotEmpty()
          email: string;

          @IsString()
          @IsNotEmpty()
          phone: string;

          @IsString()
          @IsNotEmpty()
          city: string;
        }

        it('should stop at "maxErrorMessagesLength" characters of messages of all the items', async () => {
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
            maxErrorMessagesLength: 60,
          });
          const isNumeric = vi.spyOn(pipe as any, 'isNumeric');

          const error = await pipe
            .transform(','.repeat(99), {} as ArgumentMetadata)
            .catch(err => err);

          expect(error).toBeInstanceOf(BadRequestException);
          expect(error.getResponse().message).toEqual([
            '[0] item must be a number',
            '[1] item must be a number',
            '[2] item must be a number',
            'Further validation errors were omitted',
          ]);
          // the items after the first one left out are not validated
          expect(isNumeric).toHaveBeenCalledTimes(4);
        });

        it('should not start the limit over for each item with nested errors', async () => {
          class Address {
            @IsString()
            city: string;

            @IsString()
            street: string;
          }
          class ArrItemObject {
            @ValidateNested()
            @Type(() => Address)
            address: Address;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemObject,
            stopAtFirstError: false,
            maxErrorMessagesLength: 100,
          });

          const error = await pipe
            .transform(
              new Array(100).fill({ address: {} }),
              {} as ArgumentMetadata,
            )
            .catch(err => err);

          expect(error.getResponse().message).toEqual([
            '[0] address.city must be a string',
            '[0] address.street must be a string',
            '[1] address.city must be a string',
            '[1] address.street must be a string',
            'Further validation errors were omitted',
          ]);
        });

        it('should limit the messages of all the items by default', async () => {
          const pipe = new ParseArrayPipe({
            items: Contact,
            stopAtFirstError: false,
          });

          const error = await pipe
            .transform(new Array(10_000).fill({}), {} as ArgumentMetadata)
            .catch(err => err);

          const messages: string[] = error.getResponse().message;
          expect(messages.at(-1)).toBe(
            'Further validation errors were omitted',
          );
          // about 3 million characters in full
          expect(messages.join('').length).toBeLessThan(1_001_000);
        });

        it('should not say that errors were omitted when none were left out', async () => {
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
            maxErrorMessagesLength: 10,
          });

          const error = await pipe
            .transform(['a', '1', '2'], {} as ArgumentMetadata)
            .catch(err => err);

          expect(error.getResponse().message).toEqual([
            '[0] item must be a number',
          ]);
        });

        it('should hand every error to a custom exception factory', async () => {
          const exceptionFactory = vi.fn(
            (errors: any) => new BadRequestException(errors),
          );
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
            maxErrorMessagesLength: 10,
            exceptionFactory,
          });

          const error = await pipe
            .transform(','.repeat(9), {} as ArgumentMetadata)
            .catch(err => err);

          expect(error.getResponse().message).toHaveLength(10);
          expect(exceptionFactory).toHaveBeenLastCalledWith(
            expect.arrayContaining(['[9] item must be a number']),
          );
        });

        it('should limit the validation errors that a custom factory hands back', async () => {
          class Line {
            @IsString()
            sku: string;
          }
          class Order {
            @ValidateNested({ each: true })
            @Type(() => Line)
            lines: Line[];
          }
          const exceptionFactory = vi.fn(
            (errors: any) => new BadRequestException(errors),
          );
          const pipe = new ParseArrayPipe({
            items: Order,
            stopAtFirstError: false,
            maxErrorMessagesLength: 200,
            exceptionFactory,
          });

          const error = await pipe
            .transform(
              new Array(10).fill({ lines: new Array(5).fill({}) }),
              {} as ArgumentMetadata,
            )
            .catch(err => err);

          const messages: string[] = exceptionFactory.mock.lastCall![0];
          expect(messages.at(-1)).toBe(
            'Further validation errors were omitted',
          );
          expect(messages.length).toBeLessThan(10);
          expect(error.getResponse().message).toBe(messages);
        });

        it('should collect every error when "maxErrorMessagesLength" is Infinity', async () => {
          const pipe = new ParseArrayPipe({
            items: Contact,
            stopAtFirstError: false,
            maxErrorMessagesLength: Infinity,
          });

          const error = await pipe
            .transform(new Array(4_000).fill({}), {} as ArgumentMetadata)
            .catch(err => err);

          const messages: string[] = error.getResponse().message;
          expect(messages).toHaveLength(40_000);
          expect(messages.join('').length).toBeGreaterThan(1_000_000);
          expect(messages.at(-1)).toBe('[3999] city must be a string');
        });

        it('should report every array nested in the array', async () => {
          const pipe = new ParseArrayPipe({
            items: Number,
            stopAtFirstError: false,
          });

          const error = await pipe
            .transform([[1], 2, ['3']], {} as ArgumentMetadata)
            .catch(err => err);

          expect(error).toBeInstanceOf(BadRequestException);
          expect(error.getResponse().message).toEqual([
            '[0] item must be a number',
            '[2] item must be a number',
          ]);
        });

        it('should validate each nested object and concat errors', async () => {
          class RandomObject {
            @IsDefined()
            @IsBoolean()
            isEnabled: boolean;

            @IsString()
            title: string;

            @IsDate()
            createdAt: Date;

            constructor(partial: Partial<any>) {
              Object.assign(this, partial);
            }
          }
          class ArrItemObject {
            @ValidateNested()
            random: RandomObject;
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemObject,
            stopAtFirstError: false,
          });
          try {
            await pipe.transform(
              [
                {
                  random: new RandomObject({
                    isEnabled: true,
                    title: true,
                    createdAt: new Date(),
                  }),
                },
                {
                  random: new RandomObject({
                    title: 'ok',
                    createdAt: false,
                  }),
                },
              ] as any[],
              {} as ArgumentMetadata,
            );
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual([
              '[0] random.title must be a string',
              '[1] random.isEnabled should not be null or undefined',
              '[1] random.isEnabled must be a boolean value',
              '[1] random.createdAt must be a Date instance',
            ]);
          }
        });

        it('should validate each nested array and concat errors', async () => {
          class RandomObject {
            @IsDefined()
            @IsBoolean()
            isEnabled: boolean;

            @IsString()
            title: string;

            @IsDate()
            createdAt: Date;

            constructor(partial: Partial<any>) {
              Object.assign(this, partial);
            }
          }
          class ArrItemObject {
            @Type(() => RandomObject)
            @ValidateNested({ each: true })
            random: RandomObject[];
          }
          const pipe = new ParseArrayPipe({
            items: ArrItemObject,
            stopAtFirstError: false,
          });
          try {
            await pipe.transform(
              [
                {
                  random: [
                    new RandomObject({
                      isEnabled: true,
                      title: true,
                      createdAt: new Date(),
                    }),
                    new RandomObject({
                      isEnabled: true,
                      title: true,
                      createdAt: new Date(),
                    }),
                  ],
                },
                {
                  random: [
                    new RandomObject({
                      title: 'ok',
                      createdAt: false,
                    }),
                  ],
                },
              ] as any[],
              {} as ArgumentMetadata,
            );
          } catch (err) {
            expect(err).toBeInstanceOf(BadRequestException);
            expect(err.getResponse().message).toEqual([
              '[0] random.0.title must be a string',
              '[0] random.1.title must be a string',
              '[1] random.0.isEnabled should not be null or undefined',
              '[1] random.0.isEnabled must be a boolean value',
              '[1] random.0.createdAt must be a Date instance',
            ]);
          }
        });

        describe('and "errorFormat" is "grouped"', () => {
          it('should keep the field and the message of each invalid item', async () => {
            class ArrItemWithProp {
              @IsNumber()
              number: number;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              errorFormat: 'grouped',
            });

            const error = await pipe
              .transform(
                [{ number: 'a' }, { number: 1 }, { number: 'b' }] as any[],
                {} as ArgumentMetadata,
              )
              .catch(err => err);

            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.getResponse().message).toEqual([
              '[0] number: number must be a number conforming to the specified constraints',
              '[2] number: number must be a number conforming to the specified constraints',
            ]);
          });

          it('should keep the path of a nested field', async () => {
            class Address {
              @IsString()
              city: string;
            }
            class ArrItemObject {
              @ValidateNested()
              @Type(() => Address)
              address: Address;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemObject,
              stopAtFirstError: false,
              errorFormat: 'grouped',
            });

            const error = await pipe
              .transform(
                [{ address: { city: 'Paris' } }, { address: { city: 1 } }],
                {} as ArgumentMetadata,
              )
              .catch(err => err);

            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.getResponse().message).toEqual([
              '[1] address.city: city must be a string',
            ]);
          });

          it('should list every message of a field', async () => {
            class ArrItemWithProp {
              @IsDefined()
              @IsBoolean()
              isEnabled: boolean;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              errorFormat: 'grouped',
            });

            const error = await pipe
              .transform([{}] as any[], {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse().message).toEqual([
              '[0] isEnabled: isEnabled should not be null or undefined',
              '[0] isEnabled: isEnabled must be a boolean value',
            ]);
          });

          it('should not take the note about omitted errors for a path', async () => {
            class ArrItemWithProp {
              @IsNumber()
              number: number;

              @IsString()
              title: string;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              errorFormat: 'grouped',
              maxErrorMessagesLength: 40,
            });

            const error = await pipe
              .transform([{}] as any[], {} as ArgumentMetadata)
              .catch(err => err);

            const messages: string[] = error.getResponse().message;
            expect(messages.at(-1)).toBe(
              '[0] Further validation errors were omitted',
            );
          });

          it('should not fail on a message that is not a list of strings', async () => {
            class ArrItemWithProp {
              @IsNumber()
              number: number;
            }
            const pipe = new ParseArrayPipe({
              items: ArrItemWithProp,
              stopAtFirstError: false,
              // runs for each item (validation errors) and for the array (strings)
              exceptionFactory: (errors: any[]) =>
                new BadRequestException(
                  typeof errors[0] === 'string'
                    ? errors
                    : { message: { number: 'is bad' } },
                ),
            });

            const error = await pipe
              .transform([{ number: 'a' }] as any[], {} as ArgumentMetadata)
              .catch(err => err);

            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.getResponse().message).toEqual(['[0] number: is bad']);
          });

          it('should keep the message of a primitive item', async () => {
            const pipe = new ParseArrayPipe({
              items: Number,
              stopAtFirstError: false,
              errorFormat: 'grouped',
            });

            const error = await pipe
              .transform(['1', 'a'], {} as ArgumentMetadata)
              .catch(err => err);

            expect(error.getResponse().message).toEqual([
              '[1] item must be a number',
            ]);
          });
        });
      });
    });
  });
});
