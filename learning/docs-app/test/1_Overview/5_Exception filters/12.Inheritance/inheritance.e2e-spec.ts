import {
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Module,
  UseFilters,
  type ArgumentsHost,
} from '@nestjs/common';
import { BaseExceptionFilter, NestFactory } from '@nestjs/core';
import request from 'supertest';

// 只做部分定制：先加标记，再把处理交还给基类的默认逻辑。
@Catch()
class LoggingFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse<any>().setHeader('x-custom-filter', 'yes');
    super.catch(exception, host);
  }
}

@Controller('cats')
class CatsController {
  @Get()
  // 以类绑定，由框架实例化；官方要求这类过滤器不能手动 new。
  @UseFilters(LoggingFilter)
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Inheritance：继承 BaseExceptionFilter', () => {
  it('部分自定义后调用父类，仍返回默认异常响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.headers['x-custom-filter']).toBe('yes');
      expect(response.body).toEqual({ statusCode: 403, message: 'Forbidden' });
    } finally {
      await app.close();
    }
  });
});
