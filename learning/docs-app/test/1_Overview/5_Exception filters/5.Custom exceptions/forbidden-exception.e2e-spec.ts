import { Controller, Get, HttpException, HttpStatus, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

// 自定义异常：继承 HttpException，复用其状态码与响应
class ForbiddenException extends HttpException {
  constructor() {
    super('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new ForbiddenException();
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('自定义异常：继承 HttpException', () => {
  it('子类被识别并返回其状态码和响应体', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
