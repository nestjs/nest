import { Controller, Get, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new HttpException('Forbidden', 403);
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('抛出标准 HTTP 异常：HttpException', () => {
  it('返回异常指定的状态码和标准响应体', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
