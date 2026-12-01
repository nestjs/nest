import { HttpException, HttpStatus, type ArgumentsHost } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter.js';

// 假 response 记录过滤器写入的状态码与 body
class FakeResponse {
  statusCode?: number;
  body: unknown;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(body: unknown): this {
    this.body = body;
    return this;
  }
}

describe('异常过滤器：HttpExceptionFilter 控制响应', () => {
  it('按异常状态码写入自定义 body，并带上请求路径', () => {
    const filter = new HttpExceptionFilter();
    const response = new FakeResponse();
    const request = { url: '/account' };

    // 只实现本用例用到的 switchToHttp，其余签名用类型断言补齐
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;

    filter.catch(new HttpException('Forbidden', HttpStatus.FORBIDDEN), host);

    expect(response.statusCode).toBe(403);
    expect(response.body).toEqual({
      statusCode: 403,
      timestamp: expect.any(String),
      path: '/account',
    });
  });
});
