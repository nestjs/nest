import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';

@Controller('cats')
class RouteLoggingController {
  @Get('list')
  findAll(): string {
    return 'cats';
  }
}

@Module({ controllers: [RouteLoggingController] })
class RouteLoggingModule {}

describe('路由注册日志', () => {
  it('注册路由时会打印对应的请求方法和完整路径', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

    try {
      const app = await NestFactory.create(RouteLoggingModule);
      await app.init();

      // 路由日志应包含注册路径与 HTTP 方法。
      expect(log).toHaveBeenCalledWith('Mapped {/cats/list, GET} route');
    } finally {
      log.mockRestore();
    }
  });
});
