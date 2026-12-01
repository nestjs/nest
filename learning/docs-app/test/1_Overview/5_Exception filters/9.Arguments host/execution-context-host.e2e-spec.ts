import { ExecutionContextHost } from '@nestjs/core';

describe('Arguments host：ExecutionContextHost', () => {
  it('HTTP 上下文按参数顺序取得 request 和 response', () => {
    const request = { url: '/account' };
    const response = { status: () => response };
    const host = new ExecutionContextHost([request, response]);

    expect(host.getType()).toBe('http');
    expect(host.switchToHttp().getRequest()).toBe(request);
    expect(host.switchToHttp().getResponse()).toBe(response);
  });
});
