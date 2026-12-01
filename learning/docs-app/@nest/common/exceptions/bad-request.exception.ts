import { HttpException, HttpExceptionOptions } from './http.exception.js';

export class BadRequestException extends HttpException {
  constructor(objectOrError?: unknown, descriptionOrOptions: string | HttpExceptionOptions = 'Bad Request') {
    const isStringDescription = typeof descriptionOrOptions === 'string';
    // 描述既可以直接传字符串，也可以放在 options.description
    const description = isStringDescription
      ? descriptionOrOptions
      : (descriptionOrOptions.description ?? 'Bad Request');

    super(
      // 学习版沿用对象 body 的写法：由异常自带完整响应体
      { message: objectOrError, error: description, statusCode: 400 },
      400,
      // 字符串描述时没有 options；对象时整体交给 HttpException 保存 cause
      isStringDescription ? undefined : descriptionOrOptions,
    );
  }
}
