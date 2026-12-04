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
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 官方 Catch everything 示例的平台无关写法。
@Catch()
class CatchEverythingFilter implements ExceptionFilter {
  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();

    const httpStatus = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    const responseBody = {
      statusCode: httpStatus,
      timestamp: new Date().toISOString(),
      path: httpAdapter.getRequestUrl(ctx.getRequest()),
    };

    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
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

describe('Catch everything：平台无关响应', () => {
  it('通过 HttpAdapterHost 的 getRequestUrl / reply 写响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      const httpAdapterHost = app.get(HttpAdapterHost);
      app.useGlobalFilters(new CatchEverythingFilter(httpAdapterHost));

      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        timestamp: expect.any(String),
        path: '/cats',
      });
    } finally {
      await app.close();
    }
  });
});
