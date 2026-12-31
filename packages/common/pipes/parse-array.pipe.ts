import { Injectable } from '../decorators/core/injectable.decorator.js';
import { Optional } from '../decorators/core/optional.decorator.js';
import { HttpStatus } from '../enums/http-status.enum.js';
import { Type } from '../interfaces/index.js';
import {
  ArgumentMetadata,
  PipeTransform,
} from '../interfaces/features/pipe-transform.interface.js';
import { HttpErrorByCode } from '../utils/http-error-by-code.util.js';
import { withoutArrayGaps } from '../utils/close-array-gaps.util.js';
import {
  isFunction,
  isNil,
  isObject,
  isString,
  isUndefined,
} from '../utils/shared.utils.js';
import {
  OMITTED_ERRORS_MESSAGE,
  resolveMaxErrorMessagesLength,
} from './validation-errors.constants.js';
import { ValidationPipe, ValidationPipeOptions } from './validation.pipe.js';

const VALIDATION_ERROR_MESSAGE = 'Validation failed (parsable array expected)';
const DEFAULT_ARRAY_SEPARATOR = ',';

/**
 * @publicApi
 */
export interface ParseArrayPipeOptions extends Omit<
  ValidationPipeOptions,
  'transform' | 'validateCustomDecorators' | 'exceptionFactory'
> {
  /**
   * Type for items to be converted into
   */
  items?: Type<unknown>;
  /**
   * Items separator to split string by
   * @default ','
   */
  separator?: string;
  /**
   * If true, the pipe will return null or undefined if the value is not provided
   * @default false
   */
  optional?: boolean;
  /**
   * Maximum total length, in characters, of the messages in an error response
   * of the built-in exception factory. With `stopAtFirstError: false`, the
   * messages of all the invalid items count together: once they reach it,
   * the next invalid item ends the validation, the items after it are not
   * validated, and a last message says that errors were left out. Set it to
   * `Infinity` to lift the limit.
   *
   * With a custom `exceptionFactory`, the same limit applies to the validation
   * errors that the factory's exceptions carry for each item: it is counted
   * against their property paths and constraint messages, so the rendered
   * text can be a few times longer than the limit.
   *
   * @default 1_000_000
   */
  maxErrorMessagesLength?: number;
  /**
   * A factory function that returns an exception object to be thrown
   * if validation fails.
   * @param error Error message or object
   * @returns The exception object
   */
  exceptionFactory?: (error: any) => any;
}

/** @deprecated Use `ParseArrayPipeOptions` instead. */
export type ParseArrayOptions = ParseArrayPipeOptions;

/**
 * Defines the built-in ParseArray Pipe
 *
 * @see [Built-in Pipes](https://docs.nestjs.com/pipes#built-in-pipes)
 *
 * @publicApi
 */
@Injectable()
export class ParseArrayPipe implements PipeTransform {
  protected readonly validationPipe: ValidationPipe;
  protected exceptionFactory: (error: string) => any;
  /**
   * The exceptions created by a custom exception factory. Such an exception
   * can be an `Error` that is not an `HttpException` (e.g. an `RpcException`
   * or a `WsException`), and it is told apart this way from an error thrown
   * by the code that validates an item. Each is kept with the error that the
   * factory was given.
   */
  private readonly createdExceptions = new WeakMap<object, unknown>();

  constructor(
    @Optional() protected readonly options: ParseArrayPipeOptions = {},
  ) {
    const { exceptionFactory, errorHttpStatusCode = HttpStatus.BAD_REQUEST } =
      options;
    const trackedExceptionFactory =
      exceptionFactory &&
      ((error: any) =>
        this.trackCreatedException(exceptionFactory(error), error));

    this.validationPipe = new ValidationPipe({
      transform: true,
      validateCustomDecorators: true,
      ...options,
      ...(trackedExceptionFactory && {
        exceptionFactory: trackedExceptionFactory,
      }),
    });
    this.exceptionFactory =
      trackedExceptionFactory ||
      (error => new HttpErrorByCode[errorHttpStatusCode](error));
  }

  /**
   * Method that accesses and performs optional transformation on argument for
   * in-flight requests.
   *
   * @param value currently processed route argument
   * @param metadata contains metadata about the currently processed route argument
   */
  async transform(value: unknown, metadata: ArgumentMetadata): Promise<any> {
    if (isNil(value) && !this.options.optional) {
      throw this.exceptionFactory(VALIDATION_ERROR_MESSAGE);
    } else if (isNil(value) && this.options.optional) {
      return value;
    }

    if (!Array.isArray(value)) {
      if (!isString(value)) {
        throw this.exceptionFactory(VALIDATION_ERROR_MESSAGE);
      } else {
        try {
          value = value
            .trim()
            .split(this.options.separator || DEFAULT_ARRAY_SEPARATOR);
        } catch {
          throw this.exceptionFactory(VALIDATION_ERROR_MESSAGE);
        }
      }
    } else {
      // Only the items that are present (`[, '1']` gives `['1']`), as
      // ValidationPipe does: the gaps of a sparse array would otherwise be
      // handed on unvalidated. The input array is left unchanged.
      value = withoutArrayGaps(value);
    }
    if (this.options.items) {
      const validationMetadata: ArgumentMetadata = {
        metatype: this.options.items,
        type: 'query',
      };

      const isExpectedTypePrimitive = this.isExpectedTypePrimitive();
      const toClassInstance = (item: any, index?: number) => {
        // `JSON.parse` stringifies its argument first, so an array holding a
        // single item (`[1]` becomes `'1'`) would be parsed as that item.
        if (this.options.items !== String && isString(item)) {
          try {
            item = JSON.parse(item);
          } catch {
            // Do nothing
          }
        }
        if (isExpectedTypePrimitive) {
          return this.validatePrimitive(item, index);
        }
        return this.validationPipe.transform(item, validationMetadata);
      };
      if (this.options.stopAtFirstError === false) {
        // strict compare to "false" to make sure
        // that this option is disabled by default
        const errors: string[] = [];
        // An item's exception may carry no message (e.g. from a custom
        // exception factory that reads only top-level constraints), so a
        // failed item is recorded apart from the messages.
        let hasInvalidItem = false;
        // The validation pipe applies "maxErrorMessagesLength" to the
        // messages of one item, and a string splits into up to one item per
        // character, so the messages of all the items count against it here.
        // As in the validation pipe, a custom exception factory gets them all.
        let remainingLength = this.options.exceptionFactory
          ? Infinity
          : resolveMaxErrorMessagesLength(this.options.maxErrorMessagesLength);

        // The validation errors that a custom factory's exceptions hold
        // (e.g. `errors => new BadRequestException(errors)`) are written out
        // as text below, with the whole property path on each line, so they
        // share one allowance for the array, whatever the factory.
        const validationErrorsBudget = {
          remaining: resolveMaxErrorMessagesLength(
            this.options.maxErrorMessagesLength,
          ),
        };

        const targetArray = Array.from(value as Array<unknown>);
        for (let i = 0; i < targetArray.length; i++) {
          try {
            targetArray[i] = await toClassInstance(targetArray[i]);
          } catch (err) {
            if (!err?.getResponse && !this.createdExceptions.has(err)) {
              // Not a validation error, but a failure of the code that
              // validates (e.g. an async constraint or a `@Transform()`
              // function), whether an `Error` or any other value. It is left
              // to the exception filters, as when the pipe stops at the first
              // error: in the list of messages, it would be sent as it is and
              // never logged.
              throw err;
            }
            hasInvalidItem = true;
            if (remainingLength <= 0) {
              // The array is rejected either way, so the items that are left
              // are not validated.
              errors.push(OMITTED_ERRORS_MESSAGE);
              break;
            }
            if (
              !this.chargeValidationErrors(
                this.getListedMessages(err),
                validationErrorsBudget,
              )
            ) {
              errors.push(OMITTED_ERRORS_MESSAGE);
              break;
            }
            let message: string[] | string;
            if (err.getResponse) {
              const response = this.getItemResponse(err);
              if (Array.isArray(response.message)) {
                message = response.message.map(
                  (item: string) => `[${i}] ${item}`,
                );
              } else if (
                response.message &&
                typeof response.message === 'object'
              ) {
                // "grouped" error format: the messages of each property path
                message = Object.entries<unknown>(response.message).flatMap(
                  ([path, messages]) => {
                    // "..." says that errors were left out, it is not a path
                    const prefix = path === '...' ? '' : `${path}: `;
                    return [messages]
                      .flat()
                      .map(item => `[${i}] ${prefix}${item}`);
                  },
                );
              } else {
                message = `[${i}] ${response.message}`;
              }
            } else if (err instanceof Error) {
              // An exception of the custom factory that is not an
              // HttpException (e.g. an RpcException). An Error has no
              // enumerable properties, so it would be sent as `{}`: it is
              // listed by its messages instead, as the ones above are.
              message = this.getCreatedExceptionMessages(err).map(
                item => `[${i}] ${item}`,
              );
            } else {
              message = err;
            }
            // Appended in place, since `concat()` would copy all the errors so
            // far for each invalid item, and one at a time, since one item can
            // have more errors than `push(...message)` takes arguments.
            for (const item of Array.isArray(message) ? message : [message]) {
              errors.push(item);
              remainingLength -= isString(item) ? item.length : 1;
            }
          }
        }
        if (hasInvalidItem) {
          throw this.exceptionFactory(errors as any);
        }
        return targetArray;
      } else {
        // One item at a time, up to the first that fails: validating them all
        // at once kept the validation and the exception of every item alive
        // together, and a string splits into up to one item per character.
        const targetArray = value as Array<unknown>;
        const items: unknown[] = [];
        for (let i = 0; i < targetArray.length; i++) {
          items.push(await toClassInstance(targetArray[i], i));
        }
        value = items;
      }
    }
    return value;
  }

  private trackCreatedException(exception: unknown, error: unknown): unknown {
    // The validation pipe awaits the result of the factory, so an async
    // factory's exception is tracked once it is resolved.
    if (exception instanceof Promise) {
      return exception.then(resolved =>
        this.trackCreatedException(resolved, error),
      );
    }
    if (isObject(exception)) {
      this.createdExceptions.set(exception, error);
    }
    return exception;
  }

  /**
   * The messages of an exception that a custom exception factory created and
   * that is not an `HttpException`: the errors it holds when they are a list
   * (e.g. `new RpcException(errors)` for the validation errors of an item,
   * whose message is only "Rpc Exception"), or else its message.
   */
  private getCreatedExceptionMessages(exception: Error): unknown[] {
    const getError = (exception as any).getError;
    const error = isFunction(getError) ? getError.call(exception) : undefined;
    return Array.isArray(error) ? error : [exception.message];
  }

  /**
   * The message of an item's `HttpException`: the one in its response, or the
   * response itself when it is a string or a list (e.g. of
   * `new HttpException(errors, 422)`). A response that holds none (e.g.
   * `{ code }`) does not tell what is wrong with the item, so the error that
   * the factory was given is used instead.
   */
  private getItemResponse(exception: any): { message: any } {
    const response = exception.getResponse();
    const isMessage =
      isString(response) || (Array.isArray(response) && response.length > 0);
    return {
      message:
        (isMessage ? response : response?.message) ??
        this.createdExceptions.get(exception) ??
        exception.message,
    };
  }

  /**
   * The messages of an item's exception that the pipe writes out one by one.
   */
  private getListedMessages(exception: any): unknown[] {
    if (exception.getResponse) {
      const { message } = this.getItemResponse(exception);
      if (Array.isArray(message)) {
        return message;
      }
      return isObject(message) ? Object.values(message).flat() : [];
    }
    return exception instanceof Error
      ? this.getCreatedExceptionMessages(exception)
      : [];
  }

  /**
   * Counts the validation errors among the messages against the budget, as
   * `ValidationPipe` counts them (each message with the path of its
   * property), before they are written out as text. Returns `false` once the
   * budget is spent. Any other message costs nothing here.
   */
  private chargeValidationErrors(
    messages: unknown[],
    budget: { remaining: number },
  ): boolean {
    const pending: Array<[error: any, parentPathLength: number]> = [];
    for (const message of messages) {
      if (isObject(message) && 'property' in message) {
        pending.push([message, 0]);
      }
    }
    while (pending.length > 0) {
      const [error, parentPathLength] = pending.pop()!;
      const pathLength = parentPathLength + String(error.property).length + 1;
      for (const key in error.constraints) {
        budget.remaining -= pathLength + String(error.constraints[key]).length;
      }
      if (budget.remaining <= 0) {
        return false;
      }
      if (Array.isArray(error.children)) {
        for (const child of error.children) {
          pending.push([child, pathLength]);
        }
      }
    }
    return true;
  }

  protected isExpectedTypePrimitive(): boolean {
    return [Boolean, Number, String].includes(this.options.items as any);
  }

  protected validatePrimitive(originalValue: any, index?: number) {
    if (this.options.items === Number) {
      if (!this.isNumeric(originalValue)) {
        throw this.exceptionFactory(
          `${isUndefined(index) ? '' : `[${index}] `}item must be a number`,
        );
      }
      return Number(originalValue);
    } else if (this.options.items === String) {
      // An array or an object is not read as a string: converting it joins
      // everything nested in it, at every level of nesting.
      if (isObject(originalValue)) {
        throw this.exceptionFactory(
          `${isUndefined(index) ? '' : `[${index}] `}item must be a string`,
        );
      }
      if (!isString(originalValue)) {
        return `${originalValue}`;
      }
    } else if (this.options.items === Boolean) {
      if (typeof originalValue !== 'boolean') {
        throw this.exceptionFactory(
          `${
            isUndefined(index) ? '' : `[${index}] `
          }item must be a boolean value`,
        );
      }
    }
    return originalValue;
  }

  protected isNumeric(value: unknown): boolean {
    if (typeof value === 'number') {
      return Number.isFinite(value);
    }
    // Booleans, arrays and blank strings coerce to numbers (`+true === 1`,
    // `+[2] === 2`, `+' ' === 0`), so only strings are converted.
    if (typeof value !== 'string' || value.trim() === '') {
      return false;
    }
    // Reject radix prefixes (`Number('0x10') === 16`), as ParseIntPipe and
    // ParseFloatPipe do.
    if (/^0[box]/i.test(value.trim())) {
      return false;
    }
    return Number.isFinite(Number(value));
  }
}
