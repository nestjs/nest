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
    consumer.apply(LoggerMiddleware).forRoutes({ path: 'cats', method: RequestMethod.GET });
  }
}

describe('中间件按请求方法绑定（RequestMethod）', () => {
  it('仅为配置了匹配 HTTP 方法（如 GET）的请求执行中间件，其他请求方法（如 POST）会跳过中间件', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'get-controller']);

      executionOrder.length = 0;

      await request(app.getHttpServer()).post('/cats').expect(201).expect(['post-controller']);
    } finally {
      await app.close();
    }
  });
});
