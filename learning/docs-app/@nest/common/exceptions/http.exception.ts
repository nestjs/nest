import { IntrinsicException } from './intrinsic.exception.js';

export type HttpExceptionResponse = string | Error | Record<string, unknown>;
export interface HttpExceptionOptions {
  cause?: unknown;
  description?: string;
}
export class HttpException extends IntrinsicException {
  constructor(
    private readonly response: HttpExceptionResponse,
    private readonly status: number,
    private readonly options?: HttpExceptionOptions,
  ) {
    const message =
      typeof response === 'string'
        ? response
        : typeof response.message === 'string'
          ? response.message
          : 'HTTP Exception';

    super(message);
    this.name = new.target.name;
    if (this.options?.cause !== undefined) {
      this.cause = this.options.cause;
    }
  }

  getResponse(): HttpExceptionResponse {
    return this.response;
  }

  getStatus(): number {
    return this.status;
  }
}
