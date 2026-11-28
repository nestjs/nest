import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';

@Controller('duplicate-default')
class DefaultDuplicateController {
  @Get('same')
  first(): string {
    return 'first';
  }

  @Get('same')
  second(): string {
    return 'second';
  }
}

@Module({ controllers: [DefaultDuplicateController] })
class DefaultDuplicateModule {}

@Controller('reports')
class HostlessReportsController {
  @Get('status')
  getStatus(): string {
    return 'hostless';
  }
}

@Controller({ path: 'reports', host: 'api.example.com' })
class HostSpecificReportsController {
  @Get('status')
  getStatus(): string {
    return 'host-specific';
  }
}

@Module({
  controllers: [HostlessReportsController, HostSpecificReportsController],
})
class HostOverlapModule {}

describe('路由冲突策略：默认行为', () => {
  it('未配置冲突策略时，存在重复路由也会静默初始化且不打印警告', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    try {
      // 未配置策略时，重复路由应保持默认行为：允许初始化且不告警。
      const app = await NestFactory.create(DefaultDuplicateModule);
      await app.init();

      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});

describe('路由冲突检测：Host 域名重叠', () => {
  it('配置 shadow: "error" 时，无 host 限制的路由与指定 host 的路由重叠会阻止初始化并报错', async () => {
    const app = await NestFactory.create(HostOverlapModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    // 无 host 限制的路由也能匹配 api.example.com，因此与它发生 shadow。
    await expect(app.init()).rejects.toThrow(/GET .*overlaps GET /);
  });
});
