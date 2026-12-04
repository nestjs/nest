import { Catch, Controller, Get, HttpException, HttpStatus, Module, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 全局过滤器：只加标记，具体处理交给基类。
@Catch()
class GlobalLoggingFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().setHeader('x-custom-filter', 'global');
    super.catch(exception, host);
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

describe('Inheritance：全局过滤器继承 BaseExceptionFilter', () => {
  it('从 HttpAdapterHost 取适配器注册全局过滤器，仍返回默认异常响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      // 官方方式：实例化时把 HttpAdapter 传给过滤器构造器
      const { httpAdapter } = app.get(HttpAdapterHost);
      app.useGlobalFilters(new GlobalLoggingFilter(httpAdapter));

      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.headers['x-custom-filter']).toBe('global');
      expect(response.body).toEqual({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
