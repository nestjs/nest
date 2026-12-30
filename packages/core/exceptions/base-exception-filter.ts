import {
  type ArgumentsHost,
  type ExceptionFilter,
  HttpException,
  type HttpServer,
  HttpStatus,
  Inject,
  IntrinsicException,
  Logger,
  Optional,
} from '@nestjs/common';
import { AbstractHttpAdapter } from '../adapters/index.js';
import { MESSAGES } from '../constants.js';
import { getHttpModule } from '../helpers/get-http-module.js';
import { HttpAdapterHost } from '../helpers/http-adapter-host.js';
import { isFunction, isObject } from '@nestjs/common/internal';

/**
 * How long, in milliseconds, a failed response whose "end()" a middleware has
 * replaced may take to end before it is destroyed (see `abortResponse()`).
 */
const REPLACED_END_TIMEOUT = 5_000;

export class BaseExceptionFilter<T = any> implements ExceptionFilter<T> {
  private static readonly logger = new Logger('ExceptionsHandler');

  @Optional()
  @Inject()
  protected readonly httpAdapterHost?: HttpAdapterHost;

  constructor(protected readonly applicationRef?: HttpServer) {}

  catch(exception: T, host: ArgumentsHost) {
    const applicationRef =
      this.applicationRef ||
      (this.httpAdapterHost && this.httpAdapterHost.httpAdapter)!;

    if (!(exception instanceof HttpException)) {
      return this.handleUnknownError(exception, host, applicationRef);
    }
    const res = exception.getResponse();
    const message = isObject(res)
      ? res
      : {
          statusCode: exception.getStatus(),
          message: res,
          ...(exception.errorCode !== undefined && {
            errorCode: exception.errorCode,
          }),
        };

    const response = host.getArgByIndex(1);
    if (!applicationRef.isHeadersSent(response)) {
      applicationRef.reply(response, message, exception.getStatus());
    } else {
      this.abortResponse(response, applicationRef);
    }
  }

  public handleUnknownError(
    exception: T,
    host: ArgumentsHost,
    applicationRef: AbstractHttpAdapter | HttpServer,
  ) {
    const body = this.isHttpError(exception)
      ? {
          statusCode: exception.statusCode,
          message: this.getHttpErrorMessage(exception),
        }
      : {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: MESSAGES.UNKNOWN_EXCEPTION_MESSAGE,
        };

    const response = host.getArgByIndex(1);
    if (!applicationRef.isHeadersSent(response)) {
      applicationRef.reply(response, body, body.statusCode);
    } else {
      this.abortResponse(response, applicationRef);
    }

    if (!(exception instanceof IntrinsicException)) {
      BaseExceptionFilter.logger.error(exception);
    }
  }

  /**
   * Closes a response whose headers have left already. The code that began
   * the reply (e.g. a handler on "@Res()" that a timeout interceptor gave up
   * on) is not stopped by the exception and may keep writing: ending the
   * response would pass the partial body off as complete, and a later write
   * to an ended response that has not finished yet emits an "error" nobody
   * listens to. A response that is still open is destroyed instead, which
   * discards such writes; one its writer has ended is left to finish.
   *
   * A middleware that replaces "end()" may hold back the end of a complete
   * response: "compression" until the body is compressed, "express-session"
   * until the session is saved. Such a response is only destroyed if it does
   * not end in time.
   */
  private abortResponse(
    response: any,
    applicationRef: AbstractHttpAdapter | HttpServer,
  ) {
    // A Fastify reply keeps the Node.js response in "raw"
    const rawResponse = response?.raw ?? response;
    if (
      rawResponse?.writableEnded === false &&
      isFunction(rawResponse.destroy)
    ) {
      if (!Object.hasOwn(rawResponse, 'end')) {
        rawResponse.destroy();
        return;
      }
      const timer = setTimeout(() => {
        if (!rawResponse.writableEnded) {
          rawResponse.destroy();
        }
      }, REPLACED_END_TIMEOUT);
      // No "close" follows if the client has left already
      timer.unref();
      rawResponse.once('close', () => clearTimeout(timer));
      return;
    }
    applicationRef.end(response);
  }

  public isExceptionObject(err: any): err is Error {
    return isObject(err) && !!(err as Error).message;
  }

  /**
   * Checks if the thrown error is a FastifyError or comes from the "http-errors" library.
   * @param err error object
   */
  public isHttpError(
    err: any,
  ): err is { statusCode: number; message: string; expose?: boolean } {
    if (!err || typeof err !== 'object') {
      return false;
    }

    if (
      // Fastify's schema validation errors are plain errors with this code.
      // Fastify also puts it on an error thrown inside a validator, with a
      // 500 status: that one is the application's, not the client's
      (err.constructor?.name === 'FastifyError' ||
        (err.code === 'FST_ERR_VALIDATION' && err.statusCode < 500)) &&
      typeof err.code === 'string' &&
      typeof err.statusCode === 'number'
    ) {
      return true;
    }

    // "http-errors" error signature
    if (
      typeof err.expose === 'boolean' &&
      typeof err.statusCode === 'number' &&
      err.status === err.statusCode &&
      err instanceof Error
    ) {
      return true;
    }

    // Plain "http error"-shaped values (e.g. non-Error objects thrown by third-party
    // middleware) that carry a valid HTTP status code and a message
    return (
      !(err instanceof Error) &&
      Number.isInteger(err.statusCode) &&
      err.statusCode >= 400 &&
      err.statusCode < 600 &&
      typeof err.message === 'string' &&
      err.message !== ''
    );
  }

  /**
   * Returns the message of an HTTP error (see `isHttpError()`) that may be
   * sent to the client.
   * @param err error object
   */
  public getHttpErrorMessage(err: {
    statusCode: number;
    message: string;
    expose?: boolean;
  }): string {
    // "http-errors" sets "expose" to false when the message must not
    // reach the client (5xx errors, file system errors from "send")
    return err.expose === false
      ? (getHttpModule().STATUS_CODES[err.statusCode] ??
          MESSAGES.UNKNOWN_EXCEPTION_MESSAGE)
      : err.message;
  }
}
