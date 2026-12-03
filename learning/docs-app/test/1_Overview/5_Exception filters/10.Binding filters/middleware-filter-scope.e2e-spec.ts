import {
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  MiddlewareConsumer,
  Module,
  NestMiddleware,
  NestModule,
  UseFilters,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Catch(HttpException)
class MethodFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(403).json({ handled: 'method' });
  }
}

@Catch(HttpException)
class GlobalFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    ctx.getResponse<any>().status(403).json({ handled: 'global', path: ctx.getRequest<any>().url });
  }
}

class ThrowingMiddleware implements NestMiddleware {
  use(_req: any, _res: any, _next: any): void {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Controller('cats')
class CatsController {
  @Get()
  @UseFilters(new MethodFilter())
  findAll(): string {
    return 'ok';
  }
}

@Module({ controllers: [CatsController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ThrowingMiddleware).forRoutes('cats');
  }
}

describe('Binding filters：Middleware 异常的过滤器范围', () => {
  it('只由全局过滤器处理，方法级过滤器不生效', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      app.useGlobalFilters(new GlobalFilter());
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: 'global', path: '/cats' });
    } finally {
      await app.close();
    }
  });
});
