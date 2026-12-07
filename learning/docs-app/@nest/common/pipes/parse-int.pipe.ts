import { STATUS_CODES } from 'node:http';
import { HttpStatus } from '../enums/http-status.enum.js';
import { HttpException } from '../exceptions/http.exception.js';

export interface ParseIntPipeOptions {
  errorHttpStatusCode?: number;
}

// 官方内置 ParseIntPipe 的最小实现：必填整数 + 可配置失败状态码。
export class ParseIntPipe {
  constructor(private readonly options: ParseIntPipeOptions = {}) {}

  transform(value: unknown): number {
    if (!this.isNumeric(value)) {
      const status = this.options.errorHttpStatusCode ?? HttpStatus.BAD_REQUEST;

      // 对象 body 保持官方 createBody 形态：message + 状态短语 + statusCode。
      throw new HttpException(
        {
          message: 'Validation failed (numeric string is expected)',
          error: STATUS_CODES[status] ?? 'Bad Request',
          statusCode: status,
        },
        status,
      );
    }

    return parseInt(String(value), 10);
  }

  protected isNumeric(value: unknown): boolean {
    return (
      ['string', 'number'].includes(typeof value) && /^-?\d+$/.test(String(value)) && Number.isFinite(Number(value))
    );
  }
}
