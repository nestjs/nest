import { BadRequestException, Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('password')
class PasswordController {
  @Get()
  find(): never {
    // 同一 400 下的稳定业务错误码
    throw new BadRequestException('Password is too weak', {
      errorCode: 'WEAK_PASSWORD',
    });
  }
}

@Module({
  controllers: [PasswordController],
})
class AppModule {}

describe('机器可读错误码：BadRequestException', () => {
  it('errorCode 随响应体返回', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/password').expect(400);

      expect(response.body).toEqual({
        message: 'Password is too weak',
        error: 'Bad Request',
        statusCode: 400,
        errorCode: 'WEAK_PASSWORD',
      });
    } finally {
      await app.close();
    }
  });
});
