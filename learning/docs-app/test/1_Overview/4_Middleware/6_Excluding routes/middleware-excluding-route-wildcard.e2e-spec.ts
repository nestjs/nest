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

describe('中间件按通配符路径排除：exclude(通配符子路径)', () => {
  it('配置 exclude("cats/*splat") 时，仅跳过匹配通配符子路径（如 /cats/breed）的中间件，根路径（/cats）仍会正常执行中间件', async () => {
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
