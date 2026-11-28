import { Controller, Get, Module } from '@nestjs/common';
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
class AppModule {}

describe('全局中间件：通过 app.use() 注册作用于所有路由', () => {
  it('使用 app.use() 挂载全局中间件后，访问任意控制器的路由都会先执行中间件再进入路由处理函数', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      app.use(logger);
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
