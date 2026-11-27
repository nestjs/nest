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

describe('Global middleware', () => {
  it('runs app.use middleware before every Controller route', async () => {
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
