import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

@Injectable()
class FirstMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('first-middleware');
    next();
  }
}

@Injectable()
class SecondMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('second-middleware');
    next();
  }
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
    consumer.apply(FirstMiddleware, SecondMiddleware).forRoutes(CatsController);
  }
}

describe('Middleware consumer multiple Middleware', () => {
  it('runs all configured middleware in order before the Controller', async () => {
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
