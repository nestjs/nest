import { Controller, Get, HttpException, HttpStatus, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('account')
class AccountController {
  @Get()
  find(): never {
    // errorCode 进入响应体，cause 只留给内部
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN, {
      errorCode: 'ACCOUNT_SUSPENDED',
      cause: new Error('original'),
    });
  }
}

@Module({
  controllers: [AccountController],
})
class AppModule {}

describe('机器可读错误码：HttpException', () => {
  it('字符串 response 的默认 body 并入 errorCode，且不泄露 cause', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/account').expect(403);

      // toEqual 同时确认没有残留的 cause 字段
      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Forbidden',
        errorCode: 'ACCOUNT_SUSPENDED',
      });
    } finally {
      await app.close();
    }
  });
});
