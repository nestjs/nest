import { BadRequestException, Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('bad-request')
class BadRequestController {
  @Get()
  find(): never {
    // 官方示例：message + description + cause
    throw new BadRequestException('Something bad happened', {
      cause: new Error('original'),
      description: 'Some error description',
    });
  }
}

@Module({
  controllers: [BadRequestController],
})
class AppModule {}

describe('内置 HTTP 异常：BadRequestException', () => {
  it('返回 message、error（description）和 statusCode，且不泄露 cause', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/bad-request').expect(400);

      // toEqual 会同时排除多余的 cause 字段
      expect(response.body).toEqual({
        message: 'Something bad happened',
        error: 'Some error description',
        statusCode: 400,
      });
    } finally {
      await app.close();
    }
  });
});
