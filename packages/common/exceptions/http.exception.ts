import {
  HttpExceptionBody,
  HttpExceptionBodyMessage,
} from '../interfaces/http/http-exception-body.interface.js';
import { isNumber, isObject, isString } from '../utils/shared.utils.js';
import { IntrinsicException } from './intrinsic.exception.js';

export interface HttpExceptionOptions {
  /** original cause of the error */
  cause?: unknown;
  description?: string;
  errorCode?: string;
}

export interface DescriptionAndOptions {
  description?: string;
  httpExceptionOptions?: HttpExceptionOptions;
}

/**
 * Defines the base Nest HTTP exception, which is handled by the default
 * Exceptions Handler.
 *
 * @see [Built-in HTTP exceptions](https://docs.nestjs.com/exception-filters#built-in-http-exceptions)
 *
 * @publicApi
 */
export class HttpException extends IntrinsicException {
  /**
   * Exception cause. Indicates the specific original cause of the error.
   * It is used when catching and re-throwing an error with a more-specific or useful error message in order to still have access to the original error.
   */
  public cause: unknown;
  public errorCode?: string;

  /**
   * Instantiate a plain HTTP Exception.
   *
   * @example
   * throw new HttpException('message', HttpStatus.BAD_REQUEST)
   * throw new HttpException('custom message', HttpStatus.BAD_REQUEST, {
   *  cause: new Error('Cause Error'),
   * })
   *
   *
   * @usageNotes
   * The constructor arguments define the response and the HTTP response status code.
   * - The `response` argument (required) defines the JSON response body. Alternatively, it can be an
   *  `Error`, whose message becomes the message of the exception but is not sent to the client: for an
   *  error status, the client gets the standard message of that status instead. To keep an error as the
   *  [cause](https://nodejs.org/en/blog/release/v16.9.0/#error-cause), pass it in `options.cause`.
   * - The `status` argument (required) defines the HTTP Status Code.
   * - The `options` argument (optional) defines additional error options. Currently, it supports the `cause` attribute,
   *  and can be used as an alternative way to specify the error cause: `const error = new HttpException('description', 400, { cause: new Error() });`
   *
   * By default, the JSON response body contains two properties:
   * - `statusCode`: the Http Status Code.
   * - `message`: a short description of the HTTP error by default; override this
   * by supplying a string in the `response` parameter.
   *
   * To override the entire JSON response body, pass an object to the `createBody`
   * method. Nest will serialize the object and return it as the JSON response body.
   *
   * The `status` argument is required, and should be a valid HTTP status code.
   * Best practice is to use the `HttpStatus` enum imported from `nestjs/common`.
   *
   * @param response string, object describing the error condition or the error cause.
   * @param status HTTP response status code.
   * @param options An object used to add an error cause.
   */
  constructor(
    private readonly response: string | Record<string, any>,
    private readonly status: number,
    private readonly options?: HttpExceptionOptions,
  ) {
    super();
    this.initMessage();
    this.initName();
    this.initCause();
    this.initErrorCode();
  }

  /**
   * Configures error chaining support
   *
   * @see https://nodejs.org/en/blog/release/v16.9.0/#error-cause
   * @see https://github.com/microsoft/TypeScript/issues/45167
   */
  public initCause(): void {
    if (this.options?.cause) {
      this.cause = this.options.cause;
      return;
    }
  }

  public initErrorCode(): void {
    if (this.options?.errorCode) {
      this.errorCode = this.options.errorCode;
    }
  }

  public initMessage() {
    if (isString(this.response)) {
      this.message = this.response;
    } else if (isObject(this.response) && isString(this.response.message)) {
      this.message = this.response.message;
    } else if (this.constructor) {
      // A name with no word boundary (a minified name such as "ie", or "WS")
      // gives "Error". Otherwise the message is the words of the name: an
      // acronym ("HTTP"), a word ("Proxy", also one that is not capitalized)
      // or a number
      const { name } = this.constructor;
      this.message = /[A-Z][a-z]/.test(name)
        ? name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g)!.join(' ')
        : 'Error';
    }
  }

  public initName(): void {
    this.name = this.constructor.name;
  }

  public getResponse(): string | object {
    return this.response;
  }

  public getStatus(): number {
    return this.status;
  }

  public static createBody(
    nil: null | '',
    message: HttpExceptionBodyMessage,
    statusCode: number,
  ): HttpExceptionBody;
  public static createBody(
    message: HttpExceptionBodyMessage,
    error: string,
    statusCode: number,
  ): HttpExceptionBody;
  public static createBody(
    message: HttpExceptionBodyMessage,
    error: string,
    statusCode: number,
    errorCode?: string,
  ): HttpExceptionBody;
  public static createBody<Body extends Record<string, unknown>>(
    custom: Body,
  ): Body;
  public static createBody<Body extends Record<string, unknown>>(
    arg0: null | HttpExceptionBodyMessage | Body,
    arg1?: HttpExceptionBodyMessage | string,
    statusCode?: number,
    errorCode?: string,
  ): HttpExceptionBody | Body {
    // No message, except 0, which is one
    if (!arg0 && arg0 !== 0) {
      const body: HttpExceptionBody = {
        message: arg1!,
        statusCode: statusCode!,
      };
      if (errorCode) {
        body.errorCode = errorCode;
      }
      return body;
    }

    if (isString(arg0) || Array.isArray(arg0) || isNumber(arg0)) {
      const body: HttpExceptionBody = {
        message: arg0,
        error: arg1 as string,
        statusCode: statusCode!,
      };
      if (errorCode) {
        body.errorCode = errorCode;
      }
      return body;
    }

    return arg0;
  }

  public static getDescriptionFrom(
    descriptionOrOptions: string | HttpExceptionOptions,
  ): string {
    return isString(descriptionOrOptions)
      ? descriptionOrOptions
      : (descriptionOrOptions?.description as string);
  }

  public static getHttpExceptionOptionsFrom(
    descriptionOrOptions: string | HttpExceptionOptions,
  ): HttpExceptionOptions {
    return isString(descriptionOrOptions) ? {} : descriptionOrOptions;
  }

  /**
   * Utility method used to extract the error description and httpExceptionOptions from the given argument.
   * This is used by inheriting classes to correctly parse both options.
   * @returns the error description and the httpExceptionOptions as an object.
   */
  public static extractDescriptionAndOptionsFrom(
    descriptionOrOptions: string | HttpExceptionOptions,
  ): DescriptionAndOptions {
    const description = isString(descriptionOrOptions)
      ? descriptionOrOptions
      : descriptionOrOptions?.description;

    const httpExceptionOptions = isString(descriptionOrOptions)
      ? {}
      : descriptionOrOptions;

    return {
      description,
      httpExceptionOptions,
    };
  }
}
