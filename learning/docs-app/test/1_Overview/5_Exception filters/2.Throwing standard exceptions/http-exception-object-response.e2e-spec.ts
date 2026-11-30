import { Controller, Get, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new HttpException(
      {
        status: 403,
        error: 'This is a custom message',
      },
      403,
    );
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('抛出标准 HTTP 异常：自定义对象响应体', () => {
  it('抛出 HttpException 并传入对象时，会直接将该对象作为完整 JSON 响应体返回', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({
        status: 403,
        error: 'This is a custom message',
      });
    } finally {
      await app.close();
    }
  });
});
