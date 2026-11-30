import { Controller, Get, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    const errorResponse = new Error('private internal details');

    throw new HttpException(errorResponse, 403);
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('抛出标准 HTTP 异常：传入 Error 作为 response 的现状探测', () => {
  it('将 Error 实例传给 HttpException 时，按对象响应序列化并返回空对象 {}，不会泄露 Error.message', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({
        statusCode: 403,
        message: 'Forbidden',
      });
    } finally {
      await app.close();
    }
  });
});
