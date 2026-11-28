import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { FeatureFlagsModule } from './feature-flags.module.js';
import { FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

const configuredFlags: FeatureFlags = {
  beta: true,
  legacy: false,
};

// 基础配置用例：Controller 从 forRoot() 配置的模块取得服务。
@Controller('feature-flags')
class AppController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}

  @Get()
  getFlags(): FeatureFlags {
    return this.featureFlagsService.getFlags();
  }
}

@Module({
  imports: [FeatureFlagsModule.forRoot(configuredFlags)],
  controllers: [AppController],
})
class AppModule {}

describe('动态模块配置：通过 forRoot() 传入同步配置选项', () => {
  it('会将 forRoot() 传入的配置注入到动态模块服务中，并在请求时返回对应的配置值', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/feature-flags').expect(200).expect({ beta: true, legacy: false });
    } finally {
      await app.close();
    }
  });
});
