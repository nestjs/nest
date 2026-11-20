import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { FeatureFlagsModule } from './feature-flags.module.js';
import { FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

// 两个模块分别调用 forRoot()，验证配置不会互相覆盖。
@Controller('alpha-feature-flags')
class AlphaFlagsController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

@Module({
  imports: [FeatureFlagsModule.forRoot({ alpha: true })],
  controllers: [AlphaFlagsController],
})
class AlphaFlagsModule {}

@Controller('beta-feature-flags')
class BetaFlagsController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

@Module({
  imports: [FeatureFlagsModule.forRoot({ beta: true })],
  controllers: [BetaFlagsController],
})
class BetaFlagsModule {}

@Module({
  imports: [AlphaFlagsModule, BetaFlagsModule],
})
class RepeatedForRootAppModule {}

describe('Dynamic module multiple configurations', () => {
  it('creates independent configurations when forRoot is called in separate modules', async () => {
    const app = await NestFactory.create(RepeatedForRootAppModule);

    try {
      await app.init();

      const server = app.getHttpServer();

      await request(server).get('/alpha-feature-flags').expect(200).expect({ alpha: true });
      await request(server).get('/beta-feature-flags').expect(200).expect({ beta: true });
    } finally {
      await app.close();
    }
  });
});
