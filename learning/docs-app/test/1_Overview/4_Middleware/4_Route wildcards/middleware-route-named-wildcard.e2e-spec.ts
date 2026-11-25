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

@Controller('abcd')
class AppController {
  @Get('1')
  getOne(): string[] {
    return this.recordController();
  }

  @Get('123')
  get123(): string[] {
    return this.recordController();
  }

  @Get('abc')
  getAbc(): string[] {
    return this.recordController();
  }

  private recordController(): string[] {
    executionOrder.push('controller');
    return [...executionOrder];
  }
}

@Module({
  controllers: [AppController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes('abcd/*splat');
  }
}

describe('Middleware named route wildcard', () => {
  it('runs middleware for routes with wildcard suffixes', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      for (const path of ['/abcd/1', '/abcd/123', '/abcd/abc']) {
        executionOrder.length = 0;

        await request(app.getHttpServer()).get(path).expect(200).expect(['middleware', 'controller']);
      }
    } finally {
      await app.close();
    }
  });
});
