import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { FeatureFlagsModule } from './feature-flags.module.js';
import { FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

const globalFlags: FeatureFlags = {
  enabled: true,
};

// 仅给动态模块配置对象加上 global 标记，验证全局可见性。
const globalFeatureFlagsModule = {
  ...FeatureFlagsModule.forRoot(globalFlags),
  global: true,
};

// 这个消费者没有显式导入 FeatureFlagsModule，应该仍能注入其导出的服务。
@Controller('global-feature-flags')
class GlobalFeatureFlagsController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

@Module({
  controllers: [GlobalFeatureFlagsController],
})
class GlobalFeatureFlagsConsumerModule {}

@Module({
  imports: [globalFeatureFlagsModule, GlobalFeatureFlagsConsumerModule],
})
class GlobalFeatureFlagsAppModule {}

describe('Dynamic global module', () => {
  it('makes exported providers available without an explicit import', async () => {
    const app = await NestFactory.create(GlobalFeatureFlagsAppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/global-feature-flags').expect(200).expect({ enabled: true });
    } finally {
      await app.close();
    }
  });
});
