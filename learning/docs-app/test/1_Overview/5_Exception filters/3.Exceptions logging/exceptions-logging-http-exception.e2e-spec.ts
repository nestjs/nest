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

@Controller('plain')
class PlainController {
  @Get()
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

// 继承基类并主动记录内置异常，再交回基类处理。
@Catch()
class LoggingFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    console.error(`[custom-log] ${(exception as Error).message}`);
    super.catch(exception, host);
  }
}

@Controller('filtered')
class FilteredController {
  @Get()
  @UseFilters(LoggingFilter)
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({ controllers: [PlainController] })
class PlainModule {}

@Module({ controllers: [FilteredController] })
class FilteredModule {}

describe('异常日志记录：内置异常（HttpException）', () => {
  it('未绑定自定义过滤器时，抛出 HttpException 返回 403 且不会调用 console.error 输出错误日志', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(PlainModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/plain').expect(403);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });

  it('继承 BaseExceptionFilter 的自定义过滤器可主动调用 console.error 记录日志，再交回基类返回默认 403 响应', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = await NestFactory.create(FilteredModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/filtered').expect(403);

      expect(response.body).toEqual({ statusCode: 403, message: 'Forbidden' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      errorSpy.mockRestore();
    }
  });
});
