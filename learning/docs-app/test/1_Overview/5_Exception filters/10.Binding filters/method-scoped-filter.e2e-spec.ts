import {
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Module,
  UseFilters,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Catch(HttpException)
class CustomFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    response.status(403).json({ handled: true, path: req.url });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  @UseFilters(new CustomFilter())
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Binding filters：方法级过滤器', () => {
  it('方法级 @UseFilters 的过滤器接管响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: true, path: '/cats' });
    } finally {
      await app.close();
    }
  });
});
