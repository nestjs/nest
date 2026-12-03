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

@Catch()
class CatchAllFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(500).json({ handled: 'catch-all' });
  }
}

@Catch(HttpException)
class HttpFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(403).json({ handled: 'http' });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  @UseFilters(new CatchAllFilter(), new HttpFilter())
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Catch everything：同层过滤器顺序', () => {
  it('具体类型过滤器优先于 catch-all', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: 'http' });
    } finally {
      await app.close();
    }
  });
});
