import { Catch, Controller, Get, HttpException, HttpStatus, Injectable, Module } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter, MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 只通过 APP_FILTER 注册全局过滤器，不使用 useGlobalFilters。
@Catch()
class AppFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(418).json({ handled: 'app-filter' });
  }
}

@Injectable()
class ForbiddenMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, _next: NextFunction): void {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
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
  providers: [{ provide: APP_FILTER, useClass: AppFilter }],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ForbiddenMiddleware).forRoutes(CatsController);
  }
}

describe('Middleware 异常：APP_FILTER 注册的全局过滤器', () => {
  it('APP_FILTER 过滤器处理 Middleware 异常', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(418).expect({ handled: 'app-filter' });
    } finally {
      await app.close();
    }
  });
});
