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
    executionOrder.push('controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).exclude('cats').forRoutes(CatsController);
  }
}

describe('中间件排除路由（大小写不敏感）：关闭大小写敏感后的路径排除匹配', () => {
  it('路由不区分大小写时，访问不同大小写的路径（如 /Cats）也会命中排除规则并跳过中间件', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      app.set('case sensitive routing', false);
      await app.init();

      // 路由器不区分大小写时，/Cats 也应匹配 cats 排除规则。
      await request(app.getHttpServer()).get('/Cats').expect(200).expect(['controller']);
    } finally {
      await app.close();
    }
  });
});
