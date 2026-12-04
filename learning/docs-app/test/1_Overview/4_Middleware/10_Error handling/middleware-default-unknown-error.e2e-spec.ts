import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class BoomMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, _next: NextFunction): void {
    throw new Error('middleware boom');
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): string {
    return 'cats';
  }
}

@Module({ controllers: [CatsController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(BoomMiddleware).forRoutes(CatsController);
  }
}

describe('Middleware 异常默认兜底：普通 Error', () => {
  it('返回 500 默认 JSON 并写一次错误日志', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/cats')
        .expect(500)
        .expect({ statusCode: 500, message: 'Internal server error' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });
});
