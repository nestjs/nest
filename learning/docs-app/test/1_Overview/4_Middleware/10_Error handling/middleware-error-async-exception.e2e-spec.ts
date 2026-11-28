import { Controller, Get, Injectable, Module, UnauthorizedException } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class AuthMiddleware implements NestMiddleware {
  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    if (!req.headers.authorization) {
      throw new UnauthorizedException();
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

describe('中间件异步异常处理：async 中间件抛出 HTTP 异常', () => {
  it('异步中间件抛出 UnauthorizedException 时，会正常返回 401 状态码和对应的错误响应体', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(401).expect({ statusCode: 401, message: 'Unauthorized' });
    } finally {
      await app.close();
    }
  });
});
