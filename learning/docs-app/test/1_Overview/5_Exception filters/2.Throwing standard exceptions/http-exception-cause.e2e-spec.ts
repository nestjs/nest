import { Controller, Get, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const cause = new Error('private database details');
let thrownException: HttpException | undefined;

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    const exception = new HttpException('Forbidden', 403, { cause });
    thrownException = exception;
    throw exception;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('抛出标准 HTTP 异常：异常选项中的 cause', () => {
  it('异常对象上会保留 cause 便于内部排查，但返回给客户端的响应体中不会包含 cause', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ statusCode: 403, message: 'Forbidden' });

      expect(thrownException).toBeInstanceOf(HttpException);
      expect(thrownException).toHaveProperty('cause', cause);
    } finally {
      await app.close();
    }
  });
});
