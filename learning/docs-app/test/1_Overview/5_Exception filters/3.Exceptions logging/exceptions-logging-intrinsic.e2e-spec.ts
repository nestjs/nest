import { Controller, Get, IntrinsicException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('boom')
class BoomController {
  @Get()
  find(): never {
    // 抛内置异常基类，验证默认日志策略
    throw new IntrinsicException('boom');
  }
}

@Module({
  controllers: [BoomController],
})
class AppModule {}

describe('异常日志：IntrinsicException', () => {
  it('内置异常不写错误日志，仍返回 500 默认响应', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/boom')
        .expect(500)
        .expect({ statusCode: 500, message: 'Internal server error' });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });
});
