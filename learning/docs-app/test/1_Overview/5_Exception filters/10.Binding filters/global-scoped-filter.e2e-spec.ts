import {
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Catch(HttpException)
class GlobalFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    response.status(403).json({ handled: 'global', path: req.url });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Binding filters：全局过滤器', () => {
  it('app.useGlobalFilters 注册的过滤器对所有路由生效', async () => {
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
