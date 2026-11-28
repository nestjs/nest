import { Controller, Get, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

function firstMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  executionOrder.push('first-middleware');
  next();
}

function secondMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  executionOrder.push('second-middleware');
  next();
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): string[] {
    executionOrder.push('controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(firstMiddleware, secondMiddleware).forRoutes(CatsController);
  }
}

describe('多个函数式中间件：按配置顺序依次执行', () => {
  it('在 apply() 中传入多个中间件函数时，会按声明顺序依次执行，最后再进入控制器处理函数', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/cats')
        .expect(200)
        .expect(['first-middleware', 'second-middleware', 'controller']);
    } finally {
      await app.close();
    }
  });
});
