import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { FeatureFlagsModule } from './feature-flags.module.js';
import { FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

const configuredFlags: FeatureFlags = {
  beta: true,
  legacy: false,
};

// CoreModule 配置动态模块，并通过模块类重新导出。
@Module({
  imports: [FeatureFlagsModule.forRoot(configuredFlags)],
  exports: [FeatureFlagsModule],
})
class DynamicCoreModule {}

@Controller('dynamic-re-export')
class DynamicReExportController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

// 消费者只导入 CoreModule，不直接导入 FeatureFlagsModule。
@Module({
  imports: [DynamicCoreModule],
  controllers: [DynamicReExportController],
})
class DynamicReExportConsumerModule {}

@Module({
  imports: [DynamicReExportConsumerModule],
})
class DynamicReExportAppModule {}

describe('动态模块再导出：通过中间模块 exports 传递动态模块配置与服务', () => {
  it('中间模块导入动态模块并用 exports 再导出后，只导入中间模块的消费者也能注入其服务并读取配置', async () => {
    const app = await NestFactory.create(DynamicReExportAppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/dynamic-re-export').expect(200).expect({ beta: true, legacy: false });
    } finally {
      await app.close();
    }
  });
});
