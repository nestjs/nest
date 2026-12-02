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
class ControllerFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    response.status(403).json({ handled: 'controller', path: req.url });
  }
}

@Controller('cats')
@UseFilters(new ControllerFilter())
class CatsController {
  @Get()
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Binding filters：Controller 级过滤器', () => {
  it('Controller 级 @UseFilters 对未单独绑定的路由生效', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: 'controller', path: '/cats' });
    } finally {
      await app.close();
    }
  });
});
