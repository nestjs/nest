import { Catch, Controller, Get, Module, UseFilters, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Catch()
class CatchAllFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(500).json({ handled: 'catch-all' });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  @UseFilters(new CatchAllFilter())
  findAll(): never {
    throw new Error('boom');
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Catch everything：空 @Catch()', () => {
  it('捕获未声明类型的普通异常', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(500);

      expect(response.body).toEqual({ handled: 'catch-all' });
    } finally {
      await app.close();
    }
  });
});
