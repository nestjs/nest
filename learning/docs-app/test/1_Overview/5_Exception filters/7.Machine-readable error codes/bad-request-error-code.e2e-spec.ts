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

@Controller('password-with-description')
class PasswordWithDescriptionController {
  @Get()
  find(): never {
    // errorCode 与 description、cause 组合：description 覆盖 error 字段，cause 只留给内部
    throw new BadRequestException('Password is too weak', {
      description: 'Password policy',
      errorCode: 'WEAK_PASSWORD',
      cause: new Error('original'),
    });
  }
}

@Module({
  controllers: [PasswordController, PasswordWithDescriptionController],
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

  it('errorCode 与 description、cause 组合：description 进 error，cause 不泄露', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/password-with-description').expect(400);

      // toEqual 同时确认没有残留的 cause 字段
      expect(response.body).toEqual({
        message: 'Password is too weak',
        error: 'Password policy',
        statusCode: 400,
        errorCode: 'WEAK_PASSWORD',
      });
    } finally {
      await app.close();
    }
  });
});
