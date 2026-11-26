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
  getCats(): string[] {
    return this.recordController();
  }

  @Get('breed')
  getBreed(): string[] {
    return this.recordController();
  }

  private recordController(): string[] {
    executionOrder.push('controller');
    return [...executionOrder];
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes('cats');
  }
}

describe('Middleware string route subpaths', () => {
  it('runs middleware for the configured path and its subpaths', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      for (const path of ['/cats', '/cats/breed']) {
        executionOrder.length = 0;

        await request(app.getHttpServer()).get(path).expect(200).expect(['middleware', 'controller']);
      }
    } finally {
      await app.close();
    }
  });
});
