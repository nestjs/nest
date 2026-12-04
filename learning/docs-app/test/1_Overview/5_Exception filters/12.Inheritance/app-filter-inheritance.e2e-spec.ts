import { Catch, Controller, Get, HttpException, HttpStatus, Module, type ArgumentsHost } from '@nestjs/common';
import { APP_FILTER, BaseExceptionFilter, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 与官方示例一致：继承基类，不显式声明构造器。
@Catch()
class AppFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().setHeader('x-custom-filter', 'app');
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

@Module({
  controllers: [CatsController],
  providers: [{ provide: APP_FILTER, useClass: AppFilter }],
})
class AppModule {}

describe('Inheritance：APP_FILTER 注册的全局过滤器', () => {
  it('DI 创建的过滤器继承基类后仍返回默认异常响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.headers['x-custom-filter']).toBe('app');
      expect(response.body).toEqual({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
