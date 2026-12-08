import { STATUS_CODES } from 'node:http';
import { HttpStatus } from '../enums/http-status.enum.js';
import { HttpException } from '../exceptions/http.exception.js';

// 官方内置 ParseBoolPipe 的最小实现：只接受布尔值或 "true" / "false" 字符串。
export class ParseBoolPipe {
  transform(value: unknown): boolean {
    if (value === true || value === 'true') {
      return true;
    }

    if (value === false || value === 'false') {
      return false;
    }

    // 失败响应结构与 ParseIntPipe 保持一致：message + 状态短语 + statusCode。
    throw new HttpException(
      {
        message: 'Validation failed (boolean string is expected)',
        error: STATUS_CODES[HttpStatus.BAD_REQUEST] ?? 'Bad Request',
        statusCode: HttpStatus.BAD_REQUEST,
      },
      HttpStatus.BAD_REQUEST,
    );
  }
}
