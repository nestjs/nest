import { IntrinsicException } from './intrinsic.exception.js';

export type HttpExceptionResponse = string | Error | Record<string, unknown>;
export interface HttpExceptionOptions {
  cause?: unknown;
  description?: string;
  errorCode?: string;
}
export class HttpException extends IntrinsicException {
  // 机器可读错误码，会进入响应体；与仅供内部日志的 cause 不同
  public errorCode?: string;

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
    if (this.options?.errorCode !== undefined) {
      this.errorCode = this.options.errorCode;
    }
  }

  getResponse(): HttpExceptionResponse {
    return this.response;
  }

  getStatus(): number {
    return this.status;
  }
}
