import { HttpException, HttpExceptionOptions } from './http.exception.js';

export class BadRequestException extends HttpException {
  constructor(objectOrError?: unknown, descriptionOrOptions: string | HttpExceptionOptions = 'Bad Request') {
    const isStringDescription = typeof descriptionOrOptions === 'string';
    // 描述既可以直接传字符串，也可以放在 options.description
    const description = isStringDescription
      ? descriptionOrOptions
      : (descriptionOrOptions.description ?? 'Bad Request');
    const errorCode = isStringDescription ? undefined : descriptionOrOptions.errorCode;

    super(
      {
        message: objectOrError,
        error: description,
        statusCode: 400,
        ...(errorCode !== undefined ? { errorCode } : {}),
      },
      400,
      isStringDescription ? undefined : descriptionOrOptions,
    );
  }
}
