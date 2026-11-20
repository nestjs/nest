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

describe('Dynamic module re-export', () => {
  it('shares dynamic module configuration through a re-exported module', async () => {
    const app = await NestFactory.create(DynamicReExportAppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/dynamic-re-export').expect(200).expect({ beta: true, legacy: false });
    } finally {
      await app.close();
    }
  });
});
