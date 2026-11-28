import { Controller, Header, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class ResponseHeadersController {
  // 装饰器应添加响应头，同时保留标准响应流程。
  @Post()
  @Header('Cache-Control', 'no-store')
  create(): string {
    return 'This action adds a new cat';
  }
}

@Module({ controllers: [ResponseHeadersController] })
class ResponseHeadersModule {}

describe('响应头：@Header 设置自定义响应头', () => {
  it('使用 @Header 添加响应头时，仍会正常返回 201 状态码和响应内容', async () => {
    const app = await NestFactory.create(ResponseHeadersModule);
    await app.init();

    await request(app.getHttpServer())
      .post('/cats')
      .expect(201)
      .expect('Cache-Control', 'no-store')
      .expect('This action adds a new cat');
  });
});
