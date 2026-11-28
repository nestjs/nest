import { Controller, Get, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

function logger(_req: Request, _res: Response, next: NextFunction): void {
  executionOrder.push('middleware');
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
    consumer.apply(logger).forRoutes(CatsController);
  }
}

describe('函数式中间件：直接传入函数作为中间件', () => {
  it('支持将普通函数传入 apply() 作为中间件，并在控制器处理函数之前执行', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'controller']);
    } finally {
      await app.close();
    }
  });
});
