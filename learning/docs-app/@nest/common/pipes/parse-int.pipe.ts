import { BadRequestException } from '../exceptions/bad-request.exception.js';

// 官方内置 ParseIntPipe 的最小实现：只处理必填整数。
export class ParseIntPipe {
  transform(value: unknown): number {
    if (!this.isNumeric(value)) {
      throw new BadRequestException('Validation failed (numeric string is expected)');
    }

    return parseInt(String(value), 10);
  }

  protected isNumeric(value: unknown): boolean {
    return (
      ['string', 'number'].includes(typeof value) && /^-?\d+$/.test(String(value)) && Number.isFinite(Number(value))
    );
  }
}
