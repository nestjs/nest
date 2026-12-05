import { Catch, Controller, Get, HttpException, HttpStatus, Module } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 三个 catch-all 全局过滤器，用 body 区分谁先命中。
@Catch()
class FirstGlobalFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(403).json({ handled: 'first' });
  }
}

@Catch()
class SecondGlobalFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(403).json({ handled: 'second' });
  }
}

@Catch()
class AppFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().status(403).json({ handled: 'app-filter' });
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
class PlainModule {}

@Module({
  controllers: [CatsController],
  providers: [{ provide: APP_FILTER, useClass: AppFilter }],
})
class AppFilterModule {}

describe('多全局过滤器顺序：整体 reverse()', () => {
  it('同一来源后注册的 useGlobalFilters 过滤器先命中', async () => {
    const app = await NestFactory.create(PlainModule);

    try {
      app.useGlobalFilters(new FirstGlobalFilter(), new SecondGlobalFilter());
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ handled: 'second' });
    } finally {
      await app.close();
    }
  });

  it('混合来源时后注册的 useGlobalFilters 过滤器先于 APP_FILTER', async () => {
    const app = await NestFactory.create(AppFilterModule);

    try {
      app.useGlobalFilters(new FirstGlobalFilter());
      await app.init();

      await request(app.getHttpServer()).get('/cats').expect(403).expect({ handled: 'first' });
    } finally {
      await app.close();
    }
  });
});
