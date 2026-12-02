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
class ClassFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    response.status(403).json({ handled: 'class', path: req.url });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  @UseFilters(ClassFilter)
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Binding filters：按类绑定', () => {
  it('传过滤器类时由框架实例化并执行', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: 'class', path: '/cats' });
    } finally {
      await app.close();
    }
  });
});
