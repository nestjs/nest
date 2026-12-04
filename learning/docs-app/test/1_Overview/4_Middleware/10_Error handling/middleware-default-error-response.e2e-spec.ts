import { Controller, Get, HttpException, HttpStatus, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

// 无全局过滤器时，Middleware 异常应走内置默认异常处理。
@Injectable()
class ForbiddenMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, _next: NextFunction): void {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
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
    consumer.apply(ForbiddenMiddleware).forRoutes(CatsController);
  }
}

describe('中间件异常默认兜底：无全局过滤器时委托 BaseExceptionFilter', () => {
  it('字符串 response 的 HttpException 返回标准响应体', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
