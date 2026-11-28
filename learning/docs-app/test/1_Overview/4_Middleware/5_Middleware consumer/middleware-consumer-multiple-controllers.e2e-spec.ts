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
}

@Controller('dogs')
class DogsController {
  @Get()
  findAll(): string[] {
    executionOrder.push('dogs-controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController, DogsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes(CatsController, DogsController);
  }
}

describe('中间件批量绑定多个控制器：forRoutes(ControllerA, ControllerB)', () => {
  it('会将中间件同时应用到传入 forRoutes() 的所有控制器上，访问各自路由时都会先执行中间件', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'cats-controller']);

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/dogs').expect(200).expect(['middleware', 'dogs-controller']);
    } finally {
      await app.close();
    }
  });
});
