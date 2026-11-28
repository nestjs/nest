import { Controller, Get, Injectable, Module, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

// 这个 Service 由被动态模块导入的模块提供。
@Injectable()
class ImportedService {
  getValue(): string {
    return 'provided by dynamically imported module';
  }
}

@Module({
  providers: [ImportedService],
  exports: [ImportedService],
})
class ImportedModule {}

// 动态模块对象上的 imports 应让它的 Controller 能注入 ImportedService。
@Controller('dynamic-imports')
class DynamicImportsController {
  constructor(private readonly importedService: ImportedService) {}

  @Get()
  getValue(): string {
    return this.importedService.getValue();
  }
}

@Module({
  controllers: [DynamicImportsController],
})
class DynamicFeatureModule {
  static forRoot(): DynamicModule {
    return {
      module: DynamicFeatureModule,
      imports: [ImportedModule],
    };
  }
}

@Module({
  imports: [DynamicFeatureModule.forRoot()],
})
class AppModule {}

describe('动态模块导入：通过 DynamicModule 配置对象上的 imports 解析依赖', () => {
  it('DynamicModule 返回对象中声明了 imports 时，其控制器可正常注入被导入模块导出的 Provider', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/dynamic-imports')
        .expect(200)
        .expect('provided by dynamically imported module');
    } finally {
      await app.close();
    }
  });
});
