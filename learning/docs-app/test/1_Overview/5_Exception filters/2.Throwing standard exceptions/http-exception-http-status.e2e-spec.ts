import { Controller, Get, HttpException, HttpStatus, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    // 状态码改为通过 HttpStatus 枚举表达，验证其可用性与取值
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('抛出标准 HTTP 异常：HttpStatus', () => {
  it('使用 HttpStatus.FORBIDDEN 返回 403 和标准响应体', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
