import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('error')
class ErrorController {
  @Get()
  find(): never {
    // 普通错误不属于正常流程，应写错误日志
    throw new Error('unexpected');
  }
}

@Module({
  controllers: [ErrorController],
})
class AppModule {}

describe('异常日志：普通 Error', () => {
  it('非内置异常写错误日志并返回 500', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/error')
        .expect(500)
        .expect({ statusCode: 500, message: 'Internal server error' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });
});
