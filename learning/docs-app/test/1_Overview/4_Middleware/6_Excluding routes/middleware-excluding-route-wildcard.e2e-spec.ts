import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

@Injectable()
class LoggerMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('middleware');
    next();
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): string[] {
    executionOrder.push('cats-controller');
    return executionOrder;
  }

  @Get('breed')
  findBreed(): string[] {
    executionOrder.push('breed-controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).exclude('cats/*splat').forRoutes(CatsController);
  }
}

describe('Excluding middleware by wildcard path', () => {
  it('skips middleware for matching subpaths only', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/cats/breed').expect(200).expect(['breed-controller']);

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'cats-controller']);
    } finally {
      await app.close();
    }
  });
});
