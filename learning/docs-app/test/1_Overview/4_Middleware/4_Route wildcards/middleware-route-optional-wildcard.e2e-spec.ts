import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

@Injectable()
class RequiredWildcardMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('required-wildcard');
    next();
  }
}

@Injectable()
class OptionalWildcardMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('optional-wildcard');
    next();
  }
}

@Controller('abcd')
class AppController {
  @Get()
  getBasePath(): string[] {
    executionOrder.push('controller');
    return [...executionOrder];
  }
}

@Module({
  controllers: [AppController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequiredWildcardMiddleware).forRoutes('abcd/*splat');
    consumer.apply(OptionalWildcardMiddleware).forRoutes('abcd/{*splat}');
  }
}

describe('Middleware optional route wildcard', () => {
  it('matches the base path only with an optional wildcard', async () => {
    executionOrder.length = 0;
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/abcd/').expect(200).expect(['optional-wildcard', 'controller']);
    } finally {
      await app.close();
    }
  });
});
