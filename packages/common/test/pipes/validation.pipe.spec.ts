import {
  Exclude,
  Expose,
  instanceToPlain,
  Transform,
  Type,
} from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsInstance,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
} from 'class-validator';
import { HttpStatus } from '../../enums/index.js';
import { UnprocessableEntityException } from '../../exceptions/index.js';
import { ArgumentMetadata } from '../../interfaces/index.js';
import { ValidationError } from '../../interfaces/external/validation-error.interface.js';
import { ValidationPipe } from '../../pipes/validation.pipe.js';

@Exclude()
class TestModelInternal {
  constructor() {}
  @Expose()
  @IsString()
  public prop1: string;

  @Expose()
  @IsString()
  public prop2: string;

  @Expose({ groups: ['internal'] })
  @IsString()
  @IsOptional()
  public propInternal: string;
}

class TestModel {
  @IsString()
  public prop1: string;

  @IsString()
  public prop2: string;

  @IsOptional()
  @IsString()
  public optionalProp: string;
}

class TestModelNoValidation {
  constructor() {}

  public prop1: string;
  public prop2: string;
  public optionalProp: string;
}

describe('ValidationPipe', () => {
  it('should retain array constraints alongside nested property errors', async () => {
    class Child {
      @IsString()
      name: string;
    }
    class Parent {
      @ArrayMinSize(2, { message: 'at least two children' })
      @ValidateNested({ each: true })
      @Type(() => Child)
      children: Child[];
    }
    const pipe = new ValidationPipe();
    await expect(
      pipe.transform(
        { children: [{ name: 42 }] },
        {
          type: 'body',
          metatype: Parent,
        },
      ),
    ).rejects.toMatchObject({
      response: {
        message: ['at least two children', 'children.0.name must be a string'],
      },
    });
  });

  it('should include intermediate constraints only once with their parent path', () => {
    const pipe = new ValidationPipe();
    const exception = pipe.createExceptionFactory()([
      {
        property: 'parent',
        constraints: { invalid: 'parent is invalid' },
        children: [
          {
            property: 'child',
            constraints: { invalid: 'child is invalid' },
            children: [
              {
                property: 'name',
                constraints: { isString: 'name must be a string' },
              },
            ],
          },
        ],
      },
    ]);
    expect(exception.getResponse().message).toEqual([
      'parent is invalid',
      'parent.child is invalid',
      'parent.child.name must be a string',
    ]);
  });

  describe('when errors are nested', () => {
    const nestedErrors = [
      {
        property: 'parent',
        constraints: { invalid: 'parent is invalid' },
        children: [
          {
            property: 'child',
            children: [
              {
                property: 'name',
                constraints: { isString: 'name must be a string' },
              },
              {
                property: 'age',
                constraints: { isInt: 'age must be an integer' },
              },
            ],
          },
        ],
      },
    ];
    const list = [
      'parent is invalid',
      'parent.child.name must be a string',
      'parent.child.age must be an integer',
    ];
    const grouped = {
      parent: ['parent is invalid'],
      'parent.child.name': ['name must be a string'],
      'parent.child.age': ['age must be an integer'],
    };

    it('should add them to a single list rather than copy them for each level', () => {
      const pipe = new ValidationPipe();
      const map = vi.spyOn(pipe as any, 'mapChildrenToValidationErrors');

      const exception = pipe.createExceptionFactory()(nestedErrors);
      expect(exception.getResponse().message).toEqual(list);
      expect(map).toHaveBeenCalledTimes(4);
      expect(new Set(map.mock.results.map(({ value }) => value)).size).toBe(1);
    });
    it('should add them to a single result rather than copy them for each level', () => {
      const pipe = new ValidationPipe({ errorFormat: 'grouped' });
      const group = vi.spyOn(pipe as any, 'groupValidationErrors');

      const exception = pipe.createExceptionFactory()(nestedErrors);
      expect(exception.getResponse().message).toEqual(grouped);
      expect(group).toHaveBeenCalledTimes(3);
      expect(new Set(group.mock.results.map(({ value }) => value)).size).toBe(
        1,
      );
    });
    it('should keep the errors that an override returns', () => {
      class CustomPipe extends ValidationPipe {
        protected mapChildrenToValidationErrors(
          error: ValidationError,
          parentPath?: string,
        ) {
          return [...super.mapChildrenToValidationErrors(error, parentPath)];
        }
        protected groupValidationErrors(
          validationErrors: ValidationError[],
          parentPath?: string,
        ) {
          return {
            ...super.groupValidationErrors(validationErrors, parentPath),
          };
        }
      }

      expect(
        new CustomPipe().createExceptionFactory()(nestedErrors).getResponse()
          .message,
      ).toEqual(list);
      expect(
        new CustomPipe({ errorFormat: 'grouped' })
          .createExceptionFactory()(nestedErrors)
          .getResponse().message,
      ).toEqual(grouped);
    });
  });

  describe('option: "maxErrorMessagesLength"', () => {
    const omitted = 'Further validation errors were omitted';
    const errors = [
      { property: 'a', constraints: { isString: 'a must be a string' } },
      {
        property: 'b',
        children: [
          { property: 'c', constraints: { isString: 'c must be a string' } },
          { property: 'd', constraints: { isString: 'd must be a string' } },
        ],
      },
    ];

    it('should use the default limit for a value that is not a number', () => {
      const pipe = new ValidationPipe({ maxErrorMessagesLength: NaN });
      expect(pipe['maxErrorMessagesLength']).toBe(1_000_000);
    });
    it('should leave out the messages past the limit and say so', () => {
      const pipe = new ValidationPipe({ maxErrorMessagesLength: 30 });
      expect(
        pipe.createExceptionFactory()(errors).getResponse().message,
      ).toEqual(['a must be a string', 'b.c must be a string', omitted]);
    });
    it('should leave out the messages past the limit in "grouped" format', () => {
      const pipe = new ValidationPipe({
        errorFormat: 'grouped',
        maxErrorMessagesLength: 30,
      });
      expect(
        pipe.createExceptionFactory()(errors).getResponse().message,
      ).toEqual({
        a: ['a must be a string'],
        'b.c': ['c must be a string'],
        '...': [omitted],
      });
    });
    it('should not read the errors past the limit', () => {
      const reads: string[] = [];
      const children = new Proxy(
        Array.from({ length: 1000 }, (_, i) => ({
          property: `${i}`,
          constraints: { isString: 'must be a string' },
        })),
        {
          get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) {
              reads.push(key);
            }
            return Reflect.get(target, key, receiver);
          },
        },
      );
      const pipe = new ValidationPipe({ maxErrorMessagesLength: 50 });

      const exception = pipe.createExceptionFactory()([
        { property: 'items', children },
      ]);
      expect(exception.getResponse().message.at(-1)).toBe(omitted);
      expect(reads.length).toBeLessThan(10);
    });
    it('should keep every message when the limit is lifted', () => {
      const pipe = new ValidationPipe({ maxErrorMessagesLength: Infinity });
      expect(
        pipe.createExceptionFactory()(errors).getResponse().message,
      ).toEqual([
        'a must be a string',
        'b.c must be a string',
        'b.d must be a string',
      ]);
    });
    it('should limit the messages to about a million characters by default', () => {
      // 1,200 errors 500 levels deep, each message about 1,000 characters
      // long; the walks recurse once per level, so the depth stays well
      // within the stack of a worker thread.
      let error: any = {
        property: 'x',
        children: Array.from({ length: 1200 }, () => ({
          property: 'y',
          constraints: { isString: 'y must be a string' },
        })),
      };
      for (let depth = 0; depth < 500; depth++) {
        error = { property: 'x', children: [error] };
      }

      const message: string[] = new ValidationPipe()
        .createExceptionFactory()([error])
        .getResponse().message;
      const length = message.reduce((total, item) => total + item.length, 0);
      expect(message.at(-1)).toBe(omitted);
      expect(length).toBeGreaterThan(990_000);
      expect(length).toBeLessThan(1_010_000);
    });
    it('should add the omission to a copy of the errors', () => {
      class CustomPipe extends ValidationPipe {
        protected flattenValidationErrors(validationErrors: ValidationError[]) {
          return Object.freeze(super.flattenValidationErrors(validationErrors));
        }
        protected groupValidationErrors(
          validationErrors: ValidationError[],
          parentPath?: string,
        ) {
          return Object.freeze(
            super.groupValidationErrors(validationErrors, parentPath),
          );
        }
      }

      expect(
        new CustomPipe({ maxErrorMessagesLength: 30 })
          .createExceptionFactory()(errors)
          .getResponse().message,
      ).toEqual(['a must be a string', 'b.c must be a string', omitted]);
      expect(
        new CustomPipe({ errorFormat: 'grouped', maxErrorMessagesLength: 30 })
          .createExceptionFactory()(errors)
          .getResponse().message,
      ).toEqual({
        a: ['a must be a string'],
        'b.c': ['c must be a string'],
        '...': [omitted],
      });
    });
  });

  let target: ValidationPipe;
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: TestModel,
    data: '',
  };
  const transformMetadata: ArgumentMetadata = {
    type: 'body',
    metatype: TestModelInternal,
    data: '',
  };

  describe('transform', () => {
    describe('when validation passes', () => {
      beforeEach(() => {
        target = new ValidationPipe();
      });
      it('should return the value unchanged if optional value is not defined', async () => {
        const testObj = { prop1: 'value1', prop2: 'value2' };
        expect(await target.transform(testObj, {} as any)).toBe(testObj);
        expect(
          await target.transform(testObj, metadata as any),
        ).not.toBeInstanceOf(TestModel);
      });
      it('should return the value unchanged if optional value is set undefined', async () => {
        const testObj = {
          prop1: 'value1',
          prop2: 'value2',
          optionalProp: undefined,
        };
        expect(await target.transform(testObj, {} as any)).toBe(testObj);
        expect(
          await target.transform(testObj, metadata as any),
        ).not.toBeInstanceOf(TestModel);
      });
      it('should return the value unchanged if optional value is null', async () => {
        const testObj = {
          prop1: 'value1',
          prop2: 'value2',
          optionalProp: null,
        };
        expect(await target.transform(testObj, {} as any)).toBe(testObj);
        expect(
          await target.transform(testObj, metadata as any),
        ).not.toBeInstanceOf(TestModel);
      });
      it('should return the value unchanged if optional value is set', async () => {
        const testObj = {
          prop1: 'value1',
          prop2: 'value2',
          optionalProp: 'optional value',
        };
        expect(await target.transform(testObj, {} as any)).toBe(testObj);
        expect(
          await target.transform(testObj, metadata as any),
        ).not.toBeInstanceOf(TestModel);
      });
    });
    describe('when validation fails', () => {
      beforeEach(() => {
        target = new ValidationPipe();
      });
      it('should throw an error', async () => {
        const testObj = { prop1: 'value1' };
        return expect(
          target.transform(testObj, metadata),
        ).rejects.toBeDefined();
      });

      class TestModel2 {
        @IsString()
        public prop1: string;

        @IsBoolean()
        public prop2: string;

        @IsOptional()
        @IsString()
        public optionalProp: string;
      }
      class TestModelWithNested {
        @IsString()
        prop: string;

        @IsDefined()
        @Type(() => TestModel2)
        @ValidateNested()
        test: TestModel2;
      }
      it('should flatten nested errors', async () => {
        try {
          const model = new TestModelWithNested();
          model.test = new TestModel2();
          await target.transform(model, {
            type: 'body',
            metatype: TestModelWithNested,
          });
        } catch (err) {
          expect(err.getResponse().message).toEqual([
            'prop must be a string',
            'test.prop1 must be a string',
            'test.prop2 must be a boolean value',
          ]);
        }
      });

      class TestModelForNestedArrayValidation {
        @IsString()
        public prop: string;

        @IsArray()
        @ValidateNested()
        @Type(() => TestModel2)
        public test: TestModel2[];
      }
      it('should provide complete path for nested errors', async () => {
        try {
          const model = new TestModelForNestedArrayValidation();
          model.test = [new TestModel2()];
          await target.transform(model, {
            type: 'body',
            metatype: TestModelForNestedArrayValidation,
          });
        } catch (err) {
          expect(err.getResponse().message).toEqual([
            'prop must be a string',
            'test.0.prop1 must be a string',
            'test.0.prop2 must be a boolean value',
          ]);
        }
      });

      describe('when errorFormat is "grouped"', () => {
        beforeEach(() => {
          target = new ValidationPipe({ errorFormat: 'grouped' });
        });

        it('should return grouped errors with property paths as keys', async () => {
          try {
            const model = new TestModelWithNested();
            model.test = new TestModel2();
            await target.transform(model, {
              type: 'body',
              metatype: TestModelWithNested,
            });
          } catch (err) {
            expect(err.getResponse().message).toEqual({
              prop: ['prop must be a string'],
              'test.prop1': ['prop1 must be a string'],
              'test.prop2': ['prop2 must be a boolean value'],
            });
          }
        });

        it('should return grouped errors for nested arrays', async () => {
          try {
            const model = new TestModelForNestedArrayValidation();
            model.test = [new TestModel2()];
            await target.transform(model, {
              type: 'body',
              metatype: TestModelForNestedArrayValidation,
            });
          } catch (err) {
            expect(err.getResponse().message).toEqual({
              prop: ['prop must be a string'],
              'test.0.prop1': ['prop1 must be a string'],
              'test.0.prop2': ['prop2 must be a boolean value'],
            });
          }
        });

        class NestedChildWithCustomMessage {
          @IsNotEmpty({ message: 'Name is required' })
          @IsString({ message: 'Name must be a string' })
          name: string;
        }

        class ParentWithCustomMessage {
          @IsString()
          title: string;

          @IsDefined()
          @Type(() => NestedChildWithCustomMessage)
          @ValidateNested()
          child: NestedChildWithCustomMessage;
        }

        it('should preserve custom validation messages without prepending parent path', async () => {
          try {
            const model = new ParentWithCustomMessage();
            model.child = new NestedChildWithCustomMessage();
            await target.transform(model, {
              type: 'body',
              metatype: ParentWithCustomMessage,
            });
          } catch (err) {
            const message = err.getResponse().message;
            expect(message.title).toEqual(['title must be a string']);
            // Custom messages should be preserved without 'child.' prefix in the message itself
            expect(message['child.name']).toEqual(
              expect.arrayContaining([
                'Name is required',
                'Name must be a string',
              ]),
            );
            // Verify custom messages don't have parent path prepended
            expect(message['child.name']).not.toEqual(
              expect.arrayContaining([
                'child.Name is required',
                'child.Name must be a string',
              ]),
            );
          }
        });
      });
    });
    describe('when validation transforms', () => {
      it('should return a TestModel instance', async () => {
        target = new ValidationPipe({ transform: true });
        const testObj = { prop1: 'value1', prop2: 'value2', prop3: 'value3' };
        expect(await target.transform(testObj, metadata)).toBeInstanceOf(
          TestModel,
        );
      });
      describe('when input is a query parameter (number)', () => {
        it('should parse to number', async () => {
          target = new ValidationPipe({ transform: true });
          const value = '3.14';

          expect(
            await target.transform(value, {
              metatype: Number,
              data: 'test',
              type: 'query',
            }),
          ).toBe(+value);
        });
        it('should parse undefined to undefined', async () => {
          target = new ValidationPipe({ transform: true });
          const value = undefined;

          expect(
            await target.transform(value, {
              metatype: Number,
              data: 'test',
              type: 'query',
            }),
          ).toBeUndefined();
        });
      });
      describe('when input is a path parameter (number)', () => {
        it('should parse to number', async () => {
          target = new ValidationPipe({ transform: true });
          const value = '3.14';

          expect(
            await target.transform(value, {
              metatype: Number,
              data: 'test',
              type: 'param',
            }),
          ).toBe(+value);
        });
        it('should parse undefined to undefined', async () => {
          target = new ValidationPipe({ transform: true });
          const value = undefined;

          expect(
            await target.transform(value, {
              metatype: Number,
              data: 'test',
              type: 'param',
            }),
          ).toBeUndefined();
        });
      });
      describe('when input is a query parameter (boolean)', () => {
        it('should parse the string "true" to the boolean true', async () => {
          target = new ValidationPipe({ transform: true });
          const value = 'true';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'query',
            }),
          ).toBe(true);
        });
        it('should parse the string "false" to the boolean false', async () => {
          target = new ValidationPipe({ transform: true });
          const value = 'false';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'query',
            }),
          ).toBe(false);
        });
        it('should parse an empty string to false', async () => {
          target = new ValidationPipe({ transform: true });
          const value = '';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'query',
            }),
          ).toBe(false);
        });
        it('should parse undefined to undefined', async () => {
          target = new ValidationPipe({ transform: true });
          const value = undefined;

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'query',
            }),
          ).toBeUndefined();
        });
      });
      describe('when input is a path parameter (boolean)', () => {
        it('should parse the string "true" to boolean true', async () => {
          target = new ValidationPipe({ transform: true });
          const value = 'true';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'param',
            }),
          ).toBe(true);
        });
        it('should parse the string "false" to boolean false', async () => {
          target = new ValidationPipe({ transform: true });
          const value = 'false';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'param',
            }),
          ).toBe(false);
        });
        it('should parse an empty string to false', async () => {
          target = new ValidationPipe({ transform: true });
          const value = '';

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'param',
            }),
          ).toBe(false);
        });
        it('should parse undefined to undefined', async () => {
          target = new ValidationPipe({ transform: true });
          const value = undefined;

          expect(
            await target.transform(value, {
              metatype: Boolean,
              data: 'test',
              type: 'param',
            }),
          ).toBeUndefined();
        });
      });
      describe('when validation strips', () => {
        it('should return a TestModel without extra properties', async () => {
          target = new ValidationPipe({ whitelist: true });
          const testObj = { prop1: 'value1', prop2: 'value2', prop3: 'value3' };
          expect(await target.transform(testObj, metadata)).not.toBeInstanceOf(
            TestModel,
          );
          expect(await target.transform(testObj, metadata)).not.toHaveProperty(
            'prop3',
          );
        });
      });
      describe('when validation rejects', () => {
        it('should throw an error', async () => {
          target = new ValidationPipe({
            forbidNonWhitelisted: true,
            whitelist: true,
          });
          const testObj = { prop1: 'value1', prop2: 'value2', prop3: 'value3' };
          await expect(
            target.transform(testObj, metadata),
          ).rejects.toBeDefined();
        });
      });
      describe('when transformation is internal', () => {
        it('should return a TestModel with internal property', async () => {
          target = new ValidationPipe({
            transform: true,
            transformOptions: { groups: ['internal'] },
          });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            propInternal: 'value3',
          };
          expect(
            await target.transform(testObj, transformMetadata),
          ).toHaveProperty('propInternal');
        });
      });
      describe('when transformation is external', () => {
        it('should return a TestModel without internal property', async () => {
          target = new ValidationPipe({
            transform: true,
            transformOptions: { groups: ['external'] },
          });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            propInternal: 'value3',
          };
          expect(
            await target.transform(testObj, transformMetadata),
          ).not.toHaveProperty('propInternal');
        });
      });
    });
    describe('when validation does not transform', () => {
      describe('when validation strips', () => {
        it('should return a plain object without extra properties', async () => {
          target = new ValidationPipe({ transform: false, whitelist: true });
          const testObj = { prop1: 'value1', prop2: 'value2', prop3: 'value3' };
          const result = await target.transform(testObj, metadata);

          expect(result).not.toBeInstanceOf(TestModel);
          expect(result).not.toHaveProperty('prop3');
          expect(result).not.toHaveProperty('optionalProp');
        });
        it('should return a plain object without extra properties if optional prop is defined', async () => {
          target = new ValidationPipe({ transform: false, whitelist: true });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            prop3: 'value3',
            optionalProp: 'optional value',
          };
          const result = await target.transform(testObj, metadata);
          expect(result).not.toBeInstanceOf(TestModel);
          expect(result).not.toHaveProperty('prop3');
          expect(result).toHaveProperty('optionalProp');
        });
        it('should return a plain object without extra properties if optional prop is undefined', async () => {
          target = new ValidationPipe({ transform: false, whitelist: true });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            prop3: 'value3',
            optionalProp: undefined,
          };
          const result = await target.transform(testObj, metadata);
          expect(result).not.toBeInstanceOf(TestModel);
          expect(result).not.toHaveProperty('prop3');
          expect(result).toHaveProperty('optionalProp');
        });
        it('should return a plain object without extra properties if optional prop is null', async () => {
          target = new ValidationPipe({ transform: false, whitelist: true });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            prop3: 'value3',
            optionalProp: null,
          };

          const result = await target.transform(testObj, metadata);
          expect(result).not.toBeInstanceOf(TestModel);
          expect(result).not.toHaveProperty('prop3');
          expect(result).toHaveProperty('optionalProp');
        });
        it('should strip non-whitelisted properties and apply transformOptions when transform is false', async () => {
          target = new ValidationPipe({
            transform: false,
            whitelist: true,
            transformOptions: { groups: ['external'] },
          });
          const testObj = {
            prop1: 'value1',
            prop2: 'value2',
            propInternal: 'value3',
            extra: 'x',
          };
          const result = await target.transform(testObj, transformMetadata);
          expect(result).not.toBeInstanceOf(TestModelInternal);
          expect(result).not.toHaveProperty('extra');
          expect(result).not.toHaveProperty('propInternal');
          expect(result).toEqual({ prop1: 'value1', prop2: 'value2' });
        });
      });
      describe('when validation rejects', () => {
        it('should throw an error', async () => {
          target = new ValidationPipe({
            transform: false,
            forbidNonWhitelisted: true,
            whitelist: true,
          });
          const testObj = { prop1: 'value1', prop2: 'value2', prop3: 'value3' };
          await expect(
            target.transform(testObj, metadata),
          ).rejects.toBeDefined();
        });
      });
      describe('when only transformOptions is set (Issue #18829)', () => {
        const activeTransform = vi.fn(
          ({ value }) => value === 'true' || value === true,
        );

        class QueryDto {
          @Transform(activeTransform)
          @IsBoolean()
          public active: boolean;

          @Transform(({ value }) => value.split(','))
          @IsArray()
          @IsString({ each: true })
          public tags: string[];
        }
        const queryMetadata: ArgumentMetadata = {
          type: 'query',
          metatype: QueryDto,
          data: '',
        };

        class OptionalQueryDto {
          @IsOptional()
          @IsString()
          public q?: string;
        }
        const optionalQueryMetadata: ArgumentMetadata = {
          type: 'query',
          metatype: OptionalQueryDto,
          data: '',
        };

        beforeEach(() => {
          activeTransform.mockClear();
        });

        it.each([
          {
            label: 'only transformOptions',
            options: { transformOptions: { enableImplicitConversion: true } },
          },
          {
            label: 'transformOptions with exceptionFactory',
            options: {
              transformOptions: { enableImplicitConversion: true },
              exceptionFactory: () => new Error('custom'),
            },
          },
        ])(
          'should return the incoming value without running @Transform a second time ($label)',
          async ({ options }) => {
            target = new ValidationPipe(options);
            const input = { active: 'true', tags: 'a,b' };
            const result = await target.transform(input, queryMetadata);
            expect(activeTransform).toHaveBeenCalledTimes(1);
            expect(result).toBe(input);
            expect(result).toEqual({ active: 'true', tags: 'a,b' });
          },
        );

        it('should return the incoming value unchanged for groups and empty transformOptions', async () => {
          target = new ValidationPipe({
            transformOptions: { groups: ['external'] },
          });
          const internalInput = {
            prop1: 'value1',
            prop2: 'value2',
            propInternal: 'secret',
          };
          const internalResult = await target.transform(
            internalInput,
            transformMetadata,
          );
          expect(internalResult).toBe(internalInput);
          expect(internalResult).toHaveProperty('propInternal', 'secret');

          class StrictBooleanDto {
            @Transform(({ value }) => value === 'true')
            @IsBoolean()
            public active: boolean;
          }
          const strictMetadata: ArgumentMetadata = {
            type: 'query',
            metatype: StrictBooleanDto,
            data: '',
          };
          target = new ValidationPipe({ transformOptions: {} });
          const strictInput = { active: 'true' };
          const strictResult = await target.transform(
            strictInput,
            strictMetadata,
          );
          expect(strictResult).toBe(strictInput);
          expect(strictResult).toEqual({ active: 'true' });
        });

        it('should return nil values unchanged', async () => {
          target = new ValidationPipe({
            transformOptions: { enableImplicitConversion: true },
          });
          expect(
            await target.transform(undefined, optionalQueryMetadata),
          ).toBeUndefined();
          expect(
            await target.transform(null, optionalQueryMetadata),
          ).toBeNull();
        });

        it('should return primitive and binary stand-in values unchanged when the metatype has no validation rules and reject them against rules-bearing DTOs', async () => {
          const binary = Buffer.from('abc');
          const bytes = new Uint8Array([1, 2, 3]);
          target = new ValidationPipe({
            transformOptions: { enableImplicitConversion: true },
          });
          const noRulesMetadata = {
            ...metadata,
            metatype: TestModelNoValidation,
          };
          expect(await target.transform('raw', noRulesMetadata)).toBe('raw');
          expect(await target.transform(0, noRulesMetadata)).toBe(0);
          expect(await target.transform(binary, noRulesMetadata)).toBe(binary);
          expect(await target.transform(bytes, noRulesMetadata)).toBe(bytes);

          for (const invalidValue of ['raw', binary, ['a']]) {
            await expect(
              target.transform(invalidValue, optionalQueryMetadata),
            ).rejects.toMatchObject({
              response: {
                message: ['Validation failed (object is expected)'],
              },
            });
            await expect(
              target.transform(invalidValue, queryMetadata),
            ).rejects.toBeDefined();
          }
        });

        it('should still transform when transform is enabled alongside transformOptions', async () => {
          class TransformQueryDto extends QueryDto {
            @IsNumber()
            public page: number;
          }
          const transformQueryMetadata: ArgumentMetadata = {
            type: 'query',
            metatype: TransformQueryDto,
            data: '',
          };
          target = new ValidationPipe({
            transform: true,
            transformOptions: { enableImplicitConversion: true },
          });
          const result = await target.transform(
            { active: 'true', tags: 'a,b', page: '1' },
            transformQueryMetadata,
          );
          expect(activeTransform).toHaveBeenCalledTimes(1);
          expect(result).toBeInstanceOf(TransformQueryDto);
          expect(result).toEqual({ active: true, tags: ['a', 'b'], page: 1 });
        });
      });
    });
    describe('when the value holds a sparse array', () => {
      class TagsDto {
        @IsArray()
        @IsString({ each: true })
        tags: string[];
      }
      const tagsMetadata: ArgumentMetadata = {
        type: 'body',
        metatype: TagsDto,
        data: '',
      };
      const sparse = () => {
        const tags: string[] = [];
        tags[1000] = 'a';
        return tags;
      };

      it('should return the array that was validated, without its gaps', async () => {
        for (const options of [{}, { transform: true }, { whitelist: true }]) {
          target = new ValidationPipe(options);
          const value = { tags: sparse() };
          const result = await target.transform(value, tagsMetadata);
          expect(result.tags).toEqual(['a']);
          expect(result.tags).toHaveLength(1);
        }
      });

      it('should close the gaps in place, as it strips prototype keys', async () => {
        target = new ValidationPipe({ transform: true });
        const value = { tags: sparse() };
        const { tags } = value;
        await target.transform(value, tagsMetadata);
        expect(tags).toEqual(['a']);
        expect(value.tags).toBe(tags);
      });

      it('should validate the items that are present', async () => {
        target = new ValidationPipe();
        const tags: unknown[] = [];
        tags[3] = 1;
        await expect(
          target.transform({ tags }, tagsMetadata),
        ).rejects.toBeDefined();
      });

      it('should let a subclass override closeArrayGaps', async () => {
        class KeepGapsPipe extends ValidationPipe {
          protected override closeArrayGaps() {}
        }
        target = new KeepGapsPipe();
        const result = await target.transform({ tags: sparse() }, tagsMetadata);
        expect(result.tags).toHaveLength(1001);
      });
    });
    describe("when type doesn't match", () => {
      describe('when validation rules are applied', () => {
        it('should throw an error', async () => {
          target = new ValidationPipe();
          const testObj = [
            { prop1: 'value1', prop2: 'value2', prop3: 'value3' },
          ];

          await expect(
            target.transform(testObj, metadata),
          ).rejects.toBeDefined();
          await expect(
            target.transform('string', metadata),
          ).rejects.toBeDefined();
          await expect(target.transform(true, metadata)).rejects.toBeDefined();
          await expect(target.transform(3, metadata)).rejects.toBeDefined();
        });
      });
      describe('when no validation rule is required', () => {
        class TestModelAllOptional {
          @IsOptional()
          @IsString()
          public prop1: string;
        }
        const optionalMetadata: ArgumentMetadata = {
          type: 'body',
          metatype: TestModelAllOptional,
          data: '',
        };
        const rejection = {
          response: { message: ['Validation failed (object is expected)'] },
        };

        it('should throw an error for an array or a primitive', async () => {
          for (const options of [
            {},
            { transform: true },
            { whitelist: true },
            { forbidUnknownValues: true },
          ]) {
            target = new ValidationPipe(options);
            for (const value of [[], [{ prop1: 1 }], 'string', 3, true]) {
              await expect(
                target.transform(value, optionalMetadata),
              ).rejects.toMatchObject(rejection);
            }
          }
        });
        it('should throw an error for a binary value', async () => {
          for (const options of [
            {},
            { transform: true },
            { forbidUnknownValues: true },
            { whitelist: true },
            { whitelist: true, transform: true },
            { whitelist: true, forbidNonWhitelisted: true },
          ]) {
            target = new ValidationPipe(options);
            for (const binary of [Buffer.alloc(0), Buffer.from('{}')]) {
              await expect(
                target.transform(binary, optionalMetadata),
              ).rejects.toMatchObject(rejection);
            }
          }
        });
        it('should validate the rules of the class for a binary value', async () => {
          target = new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
          });
          await expect(
            target.transform(Buffer.from('abc'), metadata),
          ).rejects.toMatchObject({
            response: {
              message: ['prop1 must be a string', 'prop2 must be a string'],
            },
          });
        });
        it('should return a binary value as it is for a class without rules', async () => {
          const binary = Buffer.from('abc');
          for (const options of [{ whitelist: true }, { transform: true }]) {
            target = new ValidationPipe(options);
            expect(
              await target.transform(binary, {
                ...optionalMetadata,
                metatype: TestModelNoValidation,
              }),
            ).toEqual(binary);
          }
          expect(binary.toString()).toBe('abc');
        });
        it('should throw an error for an empty array when non-whitelisted properties are forbidden', async () => {
          target = new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
          });
          await expect(
            target.transform([], optionalMetadata),
          ).rejects.toMatchObject(rejection);
        });
        it('should pass the error to the exception factory', async () => {
          target = new ValidationPipe({ exceptionFactory: errors => errors });
          await expect(
            target.transform([], { ...optionalMetadata, data: 'items' }),
          ).rejects.toEqual([
            {
              property: 'items',
              constraints: {
                isObject: 'Validation failed (object is expected)',
              },
              children: [],
            },
          ]);
        });
        it('should not throw an error for an object', async () => {
          target = new ValidationPipe({ transform: true });
          expect(
            await target.transform({ prop1: 'value1' }, optionalMetadata),
          ).toBeInstanceOf(TestModelAllOptional);
          expect(
            await target.transform(undefined, optionalMetadata),
          ).toBeInstanceOf(TestModelAllOptional);
        });
      });
      describe('when missing properties are skipped', () => {
        it('should throw an error for an array or a primitive', async () => {
          target = new ValidationPipe({ skipMissingProperties: true });
          for (const value of [
            [],
            [{ prop1: 'value1', prop2: 'value2' }],
            'string',
          ]) {
            await expect(
              target.transform(value, metadata),
            ).rejects.toMatchObject({
              response: {
                message: ['Validation failed (object is expected)'],
              },
            });
          }
        });
      });
      describe('when the transformer returns plain objects', () => {
        it('should not throw an error for an object', async () => {
          target = new ValidationPipe({
            transformerPackage: {
              plainToInstance: (_metatype, plain) => ({ ...(plain as object) }),
              classToPlain: object => object as object,
            },
          });
          const testObj = { prop1: 'value1', prop2: 'value2' };
          expect(await target.transform(testObj, metadata)).toBe(testObj);
        });
      });
      describe('when the metatype is not a class', () => {
        it('should not throw an error', async () => {
          // SWC passes an enum object as the metatype of an enum parameter
          const Role = { Admin: 'admin' };
          target = new ValidationPipe();
          const enumMetadata = {
            type: 'query',
            metatype: Role,
            data: 'role',
          } as ArgumentMetadata;

          expect(await target.transform('admin', enumMetadata)).toBe('admin');
          expect(
            await target.transform(undefined, enumMetadata),
          ).toBeUndefined();
        });
      });
      describe('otherwise', () => {
        it('should not reject', async () => {
          target = new ValidationPipe();
          const testObj = [
            { prop1: 'value1', prop2: 'value2', prop3: 'value3' },
          ];

          const objMetadata = { ...metadata, metatype: TestModelNoValidation };
          const result = await target.transform(testObj, objMetadata);

          expect(result).not.toBeInstanceOf(TestModel);
          expect(result).toEqual(testObj);

          // primitives
          expect(await target.transform('string', objMetadata)).toEqual(
            'string',
          );
          expect(await target.transform(3, objMetadata)).toEqual(3);
          expect(await target.transform(true, objMetadata)).toEqual(true);
        });
        it('should not leave a "constructor" key on the value', async () => {
          target = new ValidationPipe({ transform: true });
          const objMetadata = { ...metadata, metatype: TestModelNoValidation };

          for (const value of [[], [{ prop1: 'value1' }], Buffer.alloc(0)]) {
            const result = await target.transform(value, objMetadata);
            expect(Object.hasOwn(result, 'constructor')).toBe(false);
          }
        });
        it('should not make a copy of the value look like an instance of the class', async () => {
          class UserEntity {
            name: string;

            @Exclude()
            passwordHash: string;
          }
          target = new ValidationPipe({ transform: true });
          const dto = await target.transform([], {
            ...metadata,
            metatype: TestModelNoValidation,
          });

          const user = Object.assign(new UserEntity(), {
            ...dto,
            name: 'name',
            passwordHash: 'hash',
          });
          expect(instanceToPlain(user)).toEqual({ name: 'name' });
        });
      });
    });
  });

  describe('when a nested value is binary', () => {
    class Nested {
      @IsString()
      public prop: string;
    }
    class WithNested {
      @IsOptional()
      @IsObject()
      @ValidateNested()
      @Type(() => Nested)
      public nested: Nested;

      @IsOptional()
      @IsArray()
      @ValidateNested({ each: true })
      @Type(() => Nested)
      public items: Nested[];

      @ValidateIf(object => object.kind === 'nested')
      @ValidateNested()
      @Type(() => Nested)
      public conditional: Nested;

      @IsOptional()
      @IsString()
      public kind: string;

      @IsOptional()
      @IsInstance(Buffer)
      public file: Buffer;
    }
    class WithDeepNested {
      @ValidateNested()
      @Type(() => WithNested)
      public parent: WithNested;
    }
    const nestedMetadata: ArgumentMetadata = {
      type: 'body',
      metatype: WithNested,
      data: '',
    };
    const nestedMessage =
      'nested property nested must be either object or array';
    const itemsMessage =
      'each value in nested property items must be either object or array';

    it('should throw an error instead of skipping the rules of the nested class', async () => {
      for (const options of [
        {},
        { transform: true },
        { whitelist: true },
        { whitelist: true, forbidNonWhitelisted: true, transform: true },
        { forbidUnknownValues: true },
      ]) {
        target = new ValidationPipe(options);
        for (const binary of [Buffer.alloc(0), Buffer.from('abc')]) {
          await expect(
            target.transform({ nested: binary }, nestedMetadata),
          ).rejects.toMatchObject({ response: { message: [nestedMessage] } });
          await expect(
            target.transform(
              { items: [{ prop: 'value' }, binary] },
              nestedMetadata,
            ),
          ).rejects.toMatchObject({
            response: { message: [`items.${itemsMessage}`] },
          });
        }
      }
    });
    it('should throw an error for a binary value in place of the items or in a nested array', async () => {
      target = new ValidationPipe();
      await expect(
        target.transform({ items: Buffer.alloc(0) }, nestedMetadata),
      ).rejects.toMatchObject({ response: { message: [itemsMessage] } });
      await expect(
        target.transform({ items: [[Buffer.alloc(0)]] }, nestedMetadata),
      ).rejects.toMatchObject({
        response: { message: [`items.0.${itemsMessage}`] },
      });
    });
    it('should pass the path of the value to the exception factory', async () => {
      target = new ValidationPipe({ exceptionFactory: errors => errors });
      await expect(
        target.transform(
          { parent: { nested: Buffer.alloc(0), items: [Buffer.alloc(0)] } },
          { ...nestedMetadata, metatype: WithDeepNested },
        ),
      ).rejects.toEqual([
        {
          property: 'parent',
          children: [
            {
              property: 'nested',
              constraints: { nestedValidation: nestedMessage },
              children: [],
            },
            {
              property: 'items',
              children: [
                {
                  property: '0',
                  constraints: { nestedValidation: itemsMessage },
                  children: [],
                },
              ],
            },
          ],
        },
      ]);
    });
    it('should keep a custom message of the nested validation', async () => {
      class WithMessage {
        @ValidateNested({ message: '$property must be an address' })
        @Type(() => Nested)
        public address: Nested;
      }
      target = new ValidationPipe();
      await expect(
        target.transform(
          { address: Buffer.alloc(0) },
          { ...nestedMetadata, metatype: WithMessage },
        ),
      ).rejects.toMatchObject({
        response: { message: ['address must be an address'] },
      });
    });
    it('should not throw an error for a binary value that is not validated as a nested one', async () => {
      const file = Buffer.from('abc');
      target = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const result = await target.transform(
        {
          file,
          conditional: file,
          nested: { prop: 'value' },
          items: [{ prop: 'value' }],
        },
        nestedMetadata,
      );
      expect(result).toBeInstanceOf(WithNested);
      expect(result.file).toEqual(file);
      expect(result.conditional).toEqual(file);
      expect(result.nested).toBeInstanceOf(Nested);

      await expect(
        target.transform({ kind: 'nested', conditional: file }, nestedMetadata),
      ).rejects.toBeDefined();
    });
    it('should not throw an error when the validator has no metadata storage', async () => {
      target = new ValidationPipe({
        validatorPackage: { validate: () => [] },
      });
      const value = { nested: Buffer.alloc(0) };
      expect(await target.transform(value, nestedMetadata)).toBe(value);
    });
    it('should report a binary sibling inside a self-circular plain object without leaking constructor', async () => {
      target = new ValidationPipe({
        errorFormat: 'grouped',
        transformerPackage: {
          plainToInstance: <T>(_metatype: unknown, val: unknown) => val as T,
          classToPlain: val => val as object,
        },
      });
      const value: Record<string, unknown> = {
        items: [Buffer.alloc(0)],
      };
      value.nested = value;

      await expect(
        target.transform(value, nestedMetadata),
      ).rejects.toHaveProperty('response.message', {
        'items.0': [itemsMessage],
      });
      expect(Object.hasOwn(value, 'constructor')).toBe(false);
    });
    it('should report a binary sibling inside mutually circular objects produced by @Transform', async () => {
      const inner = new WithNested();
      const outer = new WithNested();
      outer.nested = inner as unknown as Nested;
      inner.nested = outer as unknown as Nested;
      inner.items = [Buffer.alloc(0) as unknown as Nested];

      class WithTransformedNested {
        @Transform(() => outer)
        @ValidateNested()
        public nested: WithNested;
      }

      target = new ValidationPipe({ errorFormat: 'grouped' });
      await expect(
        target.transform(
          { nested: {} },
          { ...nestedMetadata, metatype: WithTransformedNested },
        ),
      ).rejects.toHaveProperty('response.message', {
        'nested.nested.items.0': [itemsMessage],
      });
    });
    it.each([
      [
        'array',
        () => {
          const array: unknown[] = [];
          array.push(array, Buffer.alloc(0));
          return array;
        },
      ],
      [
        'set',
        () => {
          const set = new Set<unknown>();
          set.add(set).add(Buffer.alloc(0));
          return set;
        },
      ],
      [
        'map',
        () => {
          const map = new Map<number, unknown>();
          map.set(0, map).set(1, Buffer.alloc(0));
          return map;
        },
      ],
    ])(
      'should report binary values after a circular reference in a shared %s',
      async (_, createCollection) => {
        class WithSharedCircularCollections {
          @ValidateNested()
          public first: unknown;

          @ValidateNested()
          public second: unknown;
        }

        target = new ValidationPipe({
          errorFormat: 'grouped',
          transformerPackage: {
            plainToInstance: <T>(_metatype: unknown, val: unknown) => val as T,
            classToPlain: val => val as object,
          },
        });
        const collection = createCollection();
        const value = { first: collection, second: collection };

        await expect(
          target.transform(value, {
            ...nestedMetadata,
            metatype: WithSharedCircularCollections,
          }),
        ).rejects.toHaveProperty('response.message', {
          'first.1': ['nested property first must be either object or array'],
          'second.1': ['nested property second must be either object or array'],
        });
        expect(Object.hasOwn(value, 'constructor')).toBe(false);
      },
    );
    it('should still reject a binary value in a shared object when an earlier property is excluded by @ValidateIf', async () => {
      const shared = new WithNested();
      shared.nested = Buffer.alloc(0) as unknown as Nested;

      class WithSharedNested {
        @Transform(() => shared)
        @ValidateIf(() => false)
        @ValidateNested()
        public skipped: WithNested;

        @Transform(() => shared)
        @ValidateNested()
        public active: WithNested;
      }

      target = new ValidationPipe({ errorFormat: 'grouped' });
      await expect(
        target.transform(
          { skipped: {}, active: {} },
          { ...nestedMetadata, metatype: WithSharedNested },
        ),
      ).rejects.toHaveProperty('response.message', {
        'active.nested': [nestedMessage],
      });
    });
    it('should not follow a cycle under a property that a condition rules out', async () => {
      const cyclic = new WithNested();
      cyclic.nested = cyclic as unknown as Nested;

      class WithSkippedCycle {
        @Transform(() => cyclic)
        @ValidateIf(() => false)
        @ValidateNested()
        public skipped: WithNested;
      }

      target = new ValidationPipe();
      const value = { skipped: {} };
      expect(
        await target.transform(value, {
          ...nestedMetadata,
          metatype: WithSkippedCycle,
        }),
      ).toBe(value);
    });
    it('should not follow a cycle that "stopAtFirstError" keeps class-validator from', async () => {
      const cyclic = new WithNested();
      cyclic.nested = cyclic as unknown as Nested;

      class WithStoppedCycle {
        @Transform(() => cyclic)
        @IsString()
        @ValidateNested()
        public stopped: WithNested;
      }

      target = new ValidationPipe({ stopAtFirstError: true });
      await expect(
        target.transform(
          { stopped: {} },
          { ...nestedMetadata, metatype: WithStoppedCycle },
        ),
      ).rejects.toHaveProperty('response.message', [
        'stopped must be a string',
      ]);
    });
    it('should preserve single getter evaluation on a non-circular DTO without own object properties', async () => {
      let reads = 0;
      class WithNestedGetter {
        @IsString()
        public label: string;

        @ValidateNested()
        public get computed(): Nested | undefined {
          reads++;
          return reads === 1 ? undefined : ('invalid' as unknown as Nested);
        }
      }

      target = new ValidationPipe();
      const result = await target.transform(
        { label: 'ok' },
        { ...nestedMetadata, metatype: WithNestedGetter },
      );
      expect(result).toEqual({ label: 'ok' });
      expect(reads).toBe(1);
    });
    it('should remove temporary constructor when validate throws an unexpected error', async () => {
      const validationFailure = new Error('validator failed');
      target = new ValidationPipe({
        transformerPackage: {
          plainToInstance: <T>(_metatype: unknown, val: unknown) => val as T,
          classToPlain: val => val as object,
        },
        validatorPackage: {
          validate: () => Promise.reject(validationFailure),
        },
      });
      const value = { nested: {} };

      await expect(target.transform(value, nestedMetadata)).rejects.toBe(
        validationFailure,
      );
      expect(Object.hasOwn(value, 'constructor')).toBe(false);
    });
  });

  describe('option: "validateCustomDecorators" when metadata.type is not `body`', () => {
    describe('when is set to `true`', () => {
      it('should transform and validate', async () => {
        const target = new ValidationPipe({
          validateCustomDecorators: true,
        });

        const metadata: ArgumentMetadata = {
          type: 'custom',
          metatype: TestModel,
          data: '',
        };

        const testObj = { prop1: 'value1', prop2: 'value2' };
        expect(await target.transform(testObj, metadata)).not.toBeUndefined();
      });
    });
    describe('when is set to `false`', () => {
      it('should throw an error', async () => {
        const target = new ValidationPipe({
          validateCustomDecorators: false,
        });

        const metadata: ArgumentMetadata = {
          type: 'custom',
          metatype: TestModel,
          data: '',
        };

        const objNotFollowingTestModel = { prop1: undefined, prop2: 'value2' };
        expect(await target.transform(objNotFollowingTestModel, metadata)).to
          .not.be.undefined;
      });
    });
    describe('when is not supplied', () => {
      it('should transform and validate', async () => {
        const target = new ValidationPipe({});

        const metadata: ArgumentMetadata = {
          type: 'custom',
          metatype: TestModel,
          data: '',
        };

        const testObj = { prop1: 'value1', prop2: 'value2' };
        expect(await target.transform(testObj, metadata)).not.toBeUndefined();
      });
    });
  });

  describe('option: "errorHttpStatusCode"', () => {
    describe('when validation fails', () => {
      beforeEach(() => {
        target = new ValidationPipe({
          errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
        });
      });
      it('should throw an error', async () => {
        const testObj = { prop1: 'value1' };
        try {
          await target.transform(testObj, metadata);
        } catch (err) {
          expect(err).toBeInstanceOf(UnprocessableEntityException);
        }
      });
    });
  });

  describe('option: "validationError"', () => {
    class Item {
      @IsString()
      name: string;
    }
    class Order {
      @ValidateNested({ each: true })
      @Type(() => Item)
      items: Item[];
    }
    const orderMetadata: ArgumentMetadata = { type: 'body', metatype: Order };
    const orderOf = (length: number) => ({
      items: Array.from({ length }, () => ({ name: 1 })),
    });
    const exceptionFactory = (errors: ValidationError[]) => errors;

    it('should not expose the target of the errors by default', async () => {
      target = new ValidationPipe({ exceptionFactory });

      await expect(target.transform(orderOf(1), orderMetadata)).rejects.toEqual(
        [
          {
            property: 'items',
            children: [
              {
                property: '0',
                children: [
                  {
                    property: 'name',
                    value: 1,
                    children: [],
                    constraints: { isString: 'name must be a string' },
                  },
                ],
              },
            ],
          },
        ],
      );
    });
    it('should not expose the target of non-whitelisted properties by default', async () => {
      target = new ValidationPipe({
        exceptionFactory,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const errors: ValidationError[] = await target
        .transform({ items: [], a: 1, b: 2 }, orderMetadata)
        .catch(err => err);
      expect(errors.map(error => error.property)).toEqual(['a', 'b']);
      errors.forEach(error => expect(error).not.toHaveProperty('target'));
    });
    it('should not repeat the validated array in each of its errors', async () => {
      target = new ValidationPipe({ exceptionFactory });
      const sizeOfErrors = async (length: number) =>
        JSON.stringify(
          await target
            .transform(orderOf(length), orderMetadata)
            .catch(err => err),
        ).length;

      expect(await sizeOfErrors(200)).toBeLessThan(
        3 * (await sizeOfErrors(100)),
      );
    });
    it('should not repeat a nested value in each of the errors above it', async () => {
      class NestedOrder {
        @ValidateNested({ each: true })
        @Type(() => Item)
        items: unknown[];
      }
      target = new ValidationPipe({ exceptionFactory });
      const item = 'a'.repeat(1_000);
      const depth = 100;
      let items: unknown = [item];
      for (let i = 0; i < depth; i++) {
        items = [items];
      }

      const errors: ValidationError[] = await target
        .transform({ items }, { type: 'body', metatype: NestedOrder })
        .catch(err => err);

      let error = errors[0];
      for (let i = 0; i <= depth; i++) {
        expect(error).not.toHaveProperty('value');
        error = error.children![0];
      }
      expect(error.value).toBe(item);
      expect(error.children).toEqual([]);
      expect(JSON.stringify(errors).split(item)).toHaveLength(2);
    });
    it('should keep the value of an error without children', async () => {
      class LimitedOrder {
        @ArrayMinSize(2)
        @ValidateNested({ each: true })
        @Type(() => Item)
        items: Item[];
      }
      target = new ValidationPipe({ exceptionFactory });

      const [error]: ValidationError[] = await target
        .transform(
          { items: [{ name: 'a' }] },
          { type: 'body', metatype: LimitedOrder },
        )
        .catch(err => err);
      expect(error.constraints).toHaveProperty('arrayMinSize');
      expect(error.value).toEqual([{ name: 'a' }]);
    });
    it('should expose the value of every error when asked to', async () => {
      target = new ValidationPipe({
        exceptionFactory,
        validationError: { value: true },
      });

      const [error]: ValidationError[] = await target
        .transform(orderOf(1), orderMetadata)
        .catch(err => err);
      expect(error.value).toEqual(orderOf(1).items);
      expect(error.children![0].value).toEqual(orderOf(1).items[0]);
      expect(error).not.toHaveProperty('target');
    });
    it('should expose the target when asked to', async () => {
      target = new ValidationPipe({
        exceptionFactory,
        validationError: { target: true },
      });

      const [error]: ValidationError[] = await target
        .transform(orderOf(1), orderMetadata)
        .catch(err => err);
      expect(error.target).toEqual(orderOf(1));
      expect(error.children![0].target).toEqual(orderOf(1).items);
    });
    it('should keep the other "validationError" options', async () => {
      target = new ValidationPipe({
        exceptionFactory,
        validationError: { value: false },
      });

      const [error]: ValidationError[] = await target
        .transform(orderOf(1), orderMetadata)
        .catch(err => err);
      expect(error).not.toHaveProperty('value');
      expect(error).not.toHaveProperty('target');
    });
  });

  describe('option: "expectedType"', () => {
    class TestModel2 {
      @IsString()
      public prop1: string;

      @IsBoolean()
      public prop2: boolean;

      @IsOptional()
      @IsString()
      public optionalProp: string;
    }

    it('should validate against the expected type if presented', async () => {
      const m: ArgumentMetadata = {
        type: 'body',
        metatype: TestModel2,
        data: '',
      };

      target = new ValidationPipe({ expectedType: TestModel });
      const testObj = { prop1: 'value1', prop2: 'value2' };

      expect(await target.transform(testObj, m)).toEqual(testObj);
    });

    it('should validate against the expected type if presented and metatype is primitive type', async () => {
      const m: ArgumentMetadata = {
        type: 'body',
        metatype: String,
        data: '',
      };

      target = new ValidationPipe({ expectedType: TestModel });
      const testObj = { prop1: 'value1', prop2: 'value2' };

      expect(await target.transform(testObj, m)).toEqual(testObj);
    });
  });
  describe('Issue #17398: when only ValidationPipe-specific options are provided', () => {
    it('should return the original value when exceptionFactory is provided', async () => {
      target = new ValidationPipe({
        exceptionFactory: () => new Error('custom'),
      });
      const testObj = { prop1: 'value1', prop2: 'value2' };
      const result = await target.transform(testObj, metadata);
      expect(result).toBe(testObj);
    });

    it('should return the original value when validatorPackage is provided', async () => {
      target = new ValidationPipe({
        validatorPackage: require('class-validator'),
      });
      const testObj = { prop1: 'value1', prop2: 'value2' };
      const result = await target.transform(testObj, metadata);
      expect(result).toBe(testObj);
    });

    it('should return the original value when transformerPackage is provided', async () => {
      target = new ValidationPipe({
        transformerPackage: require('class-transformer'),
      });
      const testObj = { prop1: 'value1', prop2: 'value2' };
      const result = await target.transform(testObj, metadata);
      expect(result).toBe(testObj);
    });

    it('should return the original value when maxErrorMessagesLength is provided', async () => {
      target = new ValidationPipe({ maxErrorMessagesLength: 1000 });
      const testObj = { prop1: 'value1', prop2: 'value2' };
      const result = await target.transform(testObj, metadata);
      expect(result).toBe(testObj);
    });
  });

  describe('when another pipe is created during the validation', () => {
    it('should return the value', async () => {
      @ValidatorConstraint({ async: true })
      class CreatesPipe {
        async validate() {
          // e.g. a request-scoped pipe, created for another request
          new ValidationPipe();
          return true;
        }
      }
      class TestDto {
        @IsString()
        @Validate(CreatesPipe)
        prop: string;
      }
      target = new ValidationPipe({ whitelist: true });

      const result = await target.transform(
        { prop: 'value' },
        { type: 'body', metatype: TestDto },
      );
      expect(result).toEqual({ prop: 'value' });
    });
  });

  describe('subclass compatibility', () => {
    it('should allow subclasses to call super.stripProtoKeys', () => {
      class CustomPipe extends ValidationPipe {
        public callSuperStripProtoKeys(value: any) {
          super.stripProtoKeys(value);
        }
      }
      const pipe = new CustomPipe();
      const value = { constructor: 'malicious' };
      expect(() => pipe.callSuperStripProtoKeys(value)).not.toThrow();
      expect(value).not.toHaveProperty('constructor');
    });

    it('should invoke an overridden stripProtoKeys during transform', async () => {
      let called = false;
      class CustomPipe extends ValidationPipe {
        protected override stripProtoKeys(value: any) {
          called = true;
          super.stripProtoKeys(value);
        }
      }
      const pipe = new CustomPipe();
      const testObj = { prop1: 'value1', prop2: 'value2' };
      await pipe.transform(testObj, metadata);
      expect(called).toBe(true);
    });
  });
});
