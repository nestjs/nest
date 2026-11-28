import { Controller, Get, Module, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { FeatureFlagsModule } from './feature-flags.module.js';
import { FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

const configuredFlags: FeatureFlags = {
  beta: true,
  legacy: false,
};

// forRoot() 通过 Promise 异步返回动态模块。
class AsyncFeatureFlagsModule {
  static async forRoot(flags: FeatureFlags): Promise<DynamicModule> {
    return FeatureFlagsModule.forRoot(flags);
  }
}

@Controller('async-feature-flags')
class AppController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

@Module({
  imports: [AsyncFeatureFlagsModule.forRoot(configuredFlags)],
  controllers: [AppController],
})
class AppModule {}

describe('异步动态模块配置：等待 Promise 解析的 DynamicModule', () => {
  it('forRoot() 返回 Promise<DynamicModule> 时，会等待异步解析完成后再注册模块与提供服务', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/async-feature-flags').expect(200).expect({ beta: true, legacy: false });
    } finally {
      await app.close();
    }
  });
});
