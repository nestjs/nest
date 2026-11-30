import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new Error('database connection failed');
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('Exception filters：未知异常的默认响应', () => {
  it('Controller 抛出普通 Error 时返回默认 500 JSON', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(500).expect({
        statusCode: 500,
        message: 'Internal server error',
      });
    } finally {
      await app.close();
    }
  });
});
