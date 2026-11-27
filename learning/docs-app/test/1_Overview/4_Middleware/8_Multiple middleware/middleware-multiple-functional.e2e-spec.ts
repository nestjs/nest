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

describe('Multiple functional middleware', () => {
  it('runs function middleware sequentially in the configured order', async () => {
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
