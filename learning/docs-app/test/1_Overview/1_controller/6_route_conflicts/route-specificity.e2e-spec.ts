import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('reports')
class ReportRoutesController {
  // 通配符先声明，静态路由后声明，用于观察 specificity 的注册顺序。
  @Get('*')
  findAny(): string {
    return 'wildcard route';
  }

  @Get('summary')
  findSummary(): string {
    return 'static route';
  }
}

@Module({ controllers: [ReportRoutesController] })
class ReportRoutesModule {}

@Controller('accounts')
class EqualSpecificityController {
  @Get(':id')
  findById(): string {
    return 'first parameter route';
  }

  @Get(':slug')
  findBySlug(): string {
    return 'second parameter route';
  }
}

@Module({ controllers: [EqualSpecificityController] })
class EqualSpecificityModule {}

@Controller('users')
class UserRoutesController {
  // 参数路由先声明、静态路由后声明，验证 specificity 能解决这组重叠。
  @Get(':id')
  findById(): string {
    return 'parameter route';
  }

  @Get('me')
  findMe(): string {
    return 'static route';
  }
}

@Module({ controllers: [UserRoutesController] })
class UserRoutesModule {}

describe('路由精确度排序（specificity）', () => {
  it('静态路由会先于通配符注册并优先命中，其他路径仍由通配符兜底', async () => {
    const app = await NestFactory.create(ReportRoutesModule, {
      routeResolutionStrategy: 'specificity',
    });
    await app.init();

    const server = app.getHttpServer();

    // 静态路径应优先命中；其他路径仍由通配符处理。
    await request(server).get('/reports/summary').expect(200).expect('static route');
    await request(server).get('/reports/archive').expect(200).expect('wildcard route');
  });

  it('精确度相同的路由会保留原本的声明顺序', async () => {
    const app = await NestFactory.create(EqualSpecificityModule, {
      routeResolutionStrategy: 'specificity',
    });
    await app.init();

    // 两条参数路由具体程度相同，先声明的处理器仍应先注册。
    await request(app.getHttpServer()).get('/accounts/42').expect(200).expect('first parameter route');
  });

  it('开启 specificity 排序后，即使 shadow 策略为 error，先写 :id 再写 me 也能正常初始化并按精确度匹配', async () => {
    const app = await NestFactory.create(UserRoutesModule, {
      routeResolutionStrategy: 'specificity',
      routeConflictPolicy: { shadow: 'error' },
    });
    await app.init();

    // 静态路由应优先命中，其他路径仍由参数路由处理。
    await request(app.getHttpServer()).get('/users/me').expect(200).expect('static route');
    await request(app.getHttpServer()).get('/users/42').expect(200).expect('parameter route');
  });
});
