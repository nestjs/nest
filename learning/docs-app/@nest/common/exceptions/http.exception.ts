export type HttpExceptionResponse = string | Error | Record<string, unknown>;
export class HttpException extends Error {
  constructor(
    private readonly response: HttpExceptionResponse,
    private readonly status: number,
  ) {
    const message =
      typeof response === 'string'
        ? response
        : typeof response.message === 'string'
          ? response.message
          : 'HTTP Exception';

    super(message);
    this.name = new.target.name;
  }

  getResponse(): HttpExceptionResponse {
    return this.response;
  }

  getStatus(): number {
    return this.status;
  }
}
