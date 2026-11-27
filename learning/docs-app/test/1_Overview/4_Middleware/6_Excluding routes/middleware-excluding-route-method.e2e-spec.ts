import { Controller, Get, Injectable, Module, Post, RequestMethod } from '@nestjs/common';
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
    executionOrder.push('get-controller');
    return executionOrder;
  }

  @Post()
  create(): string[] {
    executionOrder.push('post-controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).exclude({ path: 'cats', method: RequestMethod.GET }).forRoutes(CatsController);
  }
}

describe('Excluding middleware by route method', () => {
  it('skips GET while applying middleware to POST on the same path', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      // GET 被排除；同一路径的 POST 仍应经过 Middleware。
      await request(app.getHttpServer()).get('/cats').expect(200).expect(['get-controller']);

      executionOrder.length = 0;

      await request(app.getHttpServer()).post('/cats').expect(201).expect(['middleware', 'post-controller']);
    } finally {
      await app.close();
    }
  });
});
