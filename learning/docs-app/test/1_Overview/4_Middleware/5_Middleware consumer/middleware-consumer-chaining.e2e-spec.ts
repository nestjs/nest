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
    consumer.apply(FirstMiddleware).forRoutes(CatsController).apply(SecondMiddleware).forRoutes(DogsController);
  }
}

describe('中间件消费者链式调用：通过 forRoutes() 返回值继续配置', () => {
  it('支持在 forRoutes() 之后继续链式调用 apply() 和 forRoutes()，并为不同控制器绑定各自的中间件', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/cats').expect(200).expect(['first-middleware', 'cats-controller']);

      executionOrder.length = 0;
      await request(app.getHttpServer()).get('/dogs').expect(200).expect(['second-middleware', 'dogs-controller']);
    } finally {
      await app.close();
    }
  });
});
