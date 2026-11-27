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
    executionOrder.push('controller');
    return executionOrder;
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule {}

describe('Global middleware', () => {
  it('runs app.use middleware before the Controller', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      app.use(logger);
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'controller']);
    } finally {
      await app.close();
    }
  });
});
