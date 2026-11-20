import { Controller, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FEATURE_FLAGS, FeatureFlagsService, type FeatureFlags } from './feature-flags.service.js';

// 本模块没有导入 FeatureFlagsModule，Controller 不应能注入它导出的服务。
@Controller('isolated-feature-flags')
class IsolatedController {
  constructor(private readonly featureFlagsService: FeatureFlagsService) {}
}

@Module({
  controllers: [IsolatedController],
})
class IsolatedModule {}

@Module({
  imports: [IsolatedModule],
})
class IsolatedAppModule {}

// 本 Provider 所属模块也没有导入 FeatureFlagsModule，不能直接取得其配置 token。
@Injectable()
class IsolatedTokenService {
  constructor(@Inject(FEATURE_FLAGS) private readonly flags: FeatureFlags) {}
}

@Module({
  providers: [IsolatedTokenService],
})
class IsolatedTokenModule {}

@Module({
  imports: [IsolatedTokenModule],
})
class IsolatedTokenAppModule {}

describe('Dynamic module visibility', () => {
  it('does not expose FeatureFlagsService to a module that does not import it', async () => {
    await expect(
      (async () => {
        const app = await NestFactory.create(IsolatedAppModule);
        await app.init();
      })(),
    ).rejects.toThrow();
  });

  it('does not expose FEATURE_FLAGS to a module that does not import it', async () => {
    await expect(NestFactory.create(IsolatedTokenAppModule)).rejects.toThrow(
      'IsolatedTokenService 依赖的 FEATURE_FLAGS 未在 IsolatedTokenModule 的 providers 中注册',
    );
  });
});
