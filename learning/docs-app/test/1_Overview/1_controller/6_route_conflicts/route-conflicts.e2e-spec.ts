import { All, Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';
import request from 'supertest';

@Controller('users')
class UsersController {
  // 参数路由先声明，用于观察默认声明顺序对静态路由的影响。
  @Get(':id')
  findOne(): string {
    return 'parameter route';
  }

  @Get('me')
  findMe(): string {
    return 'static route';
  }
}

@Module({ controllers: [UsersController] })
class UsersModule {}

@Controller('accounts')
class OverlappingParameterRoutesController {
  @Get(':id')
  findById(): string {
    return 'id';
  }

  @Get(':slug')
  findBySlug(): string {
    return 'slug';
  }
}

@Module({ controllers: [OverlappingParameterRoutesController] })
class OverlappingParameterRoutesModule {}

// 两个处理器映射到完全相同的 HTTP 方法和路径，用于验证 duplicate 检测。
@Controller('duplicate')
class DuplicateController {
  @Get('same')
  first(): string {
    return 'first';
  }

  @Get('same')
  second(): string {
    return 'second';
  }
}

@Module({ controllers: [DuplicateController] })
class DuplicateModule {}

// 两组不同路径各重复注册一次，用于确认异常消息包含全部冲突。
@Controller('aggregate')
class AggregatedDuplicateController {
  @Get('first')
  firstA(): string {
    return 'first A';
  }

  @Get('first')
  firstB(): string {
    return 'first B';
  }

  @Get('second')
  secondA(): string {
    return 'second A';
  }

  @Get('second')
  secondB(): string {
    return 'second B';
  }
}

@Module({ controllers: [AggregatedDuplicateController] })
class AggregatedDuplicateModule {}

@Controller('health')
class AllAndGetRoutesController {
  @All()
  handleAll(): string {
    return 'all methods';
  }

  @Get()
  handleGet(): string {
    return 'GET';
  }
}

@Module({ controllers: [AllAndGetRoutesController] })
class AllAndGetRoutesModule {}

@Controller('reports')
class WildcardAndStaticRoutesController {
  @Get('*')
  findAny(): string {
    return 'wildcard';
  }

  @Get('summary')
  findSummary(): string {
    return 'static';
  }
}

@Module({ controllers: [WildcardAndStaticRoutesController] })
class WildcardAndStaticRoutesModule {}

@Controller('reports')
class MultiSegmentWildcardRoutesController {
  @Get('*')
  findAny(): string {
    return 'wildcard';
  }

  @Get('archive/2024')
  findArchive(): string {
    return 'archive';
  }
}

@Module({ controllers: [MultiSegmentWildcardRoutesController] })
class MultiSegmentWildcardRoutesModule {}

describe('路由冲突检测与解析顺序', () => {
  it('默认按声明顺序注册时，写在前面的参数路由会遮蔽后面的静态路由', async () => {
    const app = await NestFactory.create(UsersModule);
    await app.init();

    await request(app.getHttpServer()).get('/users/me').expect(200).expect('parameter route');
  });

  it('shadow 设为 error 时，参数路由遮蔽静态路由会在初始化时抛错', async () => {
    const app = await NestFactory.create(UsersModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    await expect(app.init()).rejects.toThrow('Conflicting HTTP routes detected');
  });

  it('shadow 设为 error 时，两个能匹配同一请求的参数路由也会被视为重叠并抛错', async () => {
    const app = await NestFactory.create(OverlappingParameterRoutesModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    // 两种参数名不同，但请求可以同时匹配两条路由，因此应报告 shadow 冲突。
    await expect(app.init()).rejects.toThrow('GET /accounts/:id overlaps GET /accounts/:slug');
  });

  it('duplicate 设为 error 时，方法、路径、host 完全相同的重复路由会在初始化时抛错', async () => {
    const app = await NestFactory.create(DuplicateModule, {
      routeConflictPolicy: { duplicate: 'error' },
    });

    await expect(app.init()).rejects.toThrow('Conflicting HTTP routes detected');
  });

  it('duplicate 设为 error 时，初始化异常会把所有重复路由冲突汇总在一起报出', async () => {
    const app = await NestFactory.create(AggregatedDuplicateModule, {
      routeConflictPolicy: { duplicate: 'error' },
    });

    // 同一个异常消息必须同时列出两组不同路径的冲突。
    await expect(app.init()).rejects.toThrow(/GET \/aggregate\/first[\s\S]*GET \/aggregate\/second/);
  });

  it('duplicate 设为 warn 时，会通过 Logger.warn 打印告警但不阻止初始化', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    try {
      const app = await NestFactory.create(DuplicateModule, {
        routeConflictPolicy: { duplicate: 'warn' },
      });

      // warn 策略应调用学习版 Logger，但不阻止初始化。
      await app.init();
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('GET /duplicate/same'));
    } finally {
      warning.mockRestore();
    }
  });

  it('shadow 设为 warn 时，会通过 Logger.warn 打印遮蔽告警但不阻止初始化', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    try {
      const app = await NestFactory.create(UsersModule, {
        routeConflictPolicy: { shadow: 'warn' },
      });

      // shadow 冲突应通过 Logger 告警，但不阻止初始化。
      await app.init();
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('GET /users/:id overlaps GET /users/me'));
    } finally {
      warning.mockRestore();
    }
  });

  it('duplicate 设为 off 时，静默忽略重复路由且不打印警告', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    try {
      const app = await NestFactory.create(DuplicateModule, {
        routeConflictPolicy: { duplicate: 'off' },
      });

      // off 应静默忽略冲突，同时允许应用初始化。
      await app.init();
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('shadow 设为 off 时，静默忽略参数路由与静态路由的重叠且不打印警告', async () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    try {
      const app = await NestFactory.create(UsersModule, {
        routeConflictPolicy: { shadow: 'off' },
      });

      // shadow:off 应静默忽略参数与静态路由冲突。
      await app.init();
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('开启 specificity 排序策略时，静态路由会优先于先声明的参数路由匹配', async () => {
    const app = await NestFactory.create(UsersModule, {
      routeResolutionStrategy: 'specificity',
    });
    await app.init();

    // 静态路由后声明，但 specificity 应让它先匹配。
    await request(app.getHttpServer()).get('/users/me').expect(200).expect('static route');
  });

  it('shadow 设为 error 时，同一路径上 @All 与 @Get 方法重叠会阻止初始化并报错', async () => {
    const app = await NestFactory.create(AllAndGetRoutesModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    // 同一路径下，ALL 与 GET 的请求方法范围有重叠，应归类为 shadow。
    await expect(app.init()).rejects.toThrow(/ALL .* overlaps GET /);
  });

  it('shadow 设为 error 时，通配符路由与单段静态路由重叠会阻止初始化并报错', async () => {
    const app = await NestFactory.create(WildcardAndStaticRoutesModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    // 通配符也能匹配静态路由的路径，应在初始化时报告重叠。
    await expect(app.init()).rejects.toThrow(/GET .*overlaps GET .*summary/);
  });

  it('shadow 设为 error 时，尾部通配符与更深层级的静态路径重叠会阻止初始化并报错', async () => {
    const app = await NestFactory.create(MultiSegmentWildcardRoutesModule, {
      routeConflictPolicy: { shadow: 'error' },
    });

    // /reports/* 能覆盖 /reports/archive/2024，应在初始化时报告冲突。
    await expect(app.init()).rejects.toThrow(/overlaps.*archive\/2024/);
  });
});
