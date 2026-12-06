import { Controller, Get, HttpException, HttpStatus, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

class ForbiddenException extends HttpException {
  constructor() {
    super('Custom forbidden', HttpStatus.FORBIDDEN);
  }
}

@Controller('custom')
class CustomController {
  @Get()
  findAll(): never {
    throw new ForbiddenException();
  }
}

@Module({ controllers: [CustomController] })
class AppModule {}

describe('Custom exceptions：日志策略', () => {
  it('自定义异常子类按 HttpException 识别，返回 403 且不写日志', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/custom').expect(403);

      expect(response.body).toEqual({ statusCode: 403, message: 'Custom forbidden' });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });
});
