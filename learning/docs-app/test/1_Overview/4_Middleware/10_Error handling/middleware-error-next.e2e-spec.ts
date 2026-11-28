import { Controller, Get, Injectable, Module, UnauthorizedException } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class AuthMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    if (!req.headers.authorization) {
      next(new UnauthorizedException());
      return;
    }

    next();
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): string {
    return 'cats';
  }
}

@Module({
  controllers: [CatsController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AuthMiddleware).forRoutes(CatsController);
  }
}

describe('Middleware next(error) handling', () => {
  it('returns 401 when middleware passes UnauthorizedException to next', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(401).expect({ statusCode: 401, message: 'Unauthorized' });
    } finally {
      await app.close();
    }
  });
});
