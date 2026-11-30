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

describe('异常过滤器默认行为：未知异常的兜底响应', () => {
  it('控制器抛出普通 Error 时，默认返回 500 状态码和标准的内部服务器错误 JSON', async () => {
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
