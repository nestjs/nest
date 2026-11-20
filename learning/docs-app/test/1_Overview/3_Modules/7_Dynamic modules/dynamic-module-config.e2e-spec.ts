import { Controller, Get, Inject, Injectable, Module, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const FEATURE_FLAGS = 'FEATURE_FLAGS';
type FeatureFlags = Record<string, boolean>;

const configuredFlags: FeatureFlags = {
  beta: true,
  legacy: false,
};

//-------------------------------FeatureFlagsModule---------------------------------

@Injectable()
class FeatureFlagsService {
  constructor(@Inject(FEATURE_FLAGS) private readonly flags: FeatureFlags) {}

  getFlags(): FeatureFlags {
    return this.flags;
  }
}

@Module({
  providers: [FeatureFlagsService],
  exports: [FeatureFlagsService],
})
class FeatureFlagsModule {
  static forRoot(flags: FeatureFlags): DynamicModule {
    return {
      module: FeatureFlagsModule,
      providers: [{ provide: FEATURE_FLAGS, useValue: flags }],
    };
  }
}

//-------------------------------AppModule---------------------------------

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

//-------------------------------IsolatedAppModule---------------------------------

// 这个模块没有 imports FeatureFlagsModule，所以不应看到它导出的 FeatureFlagsService。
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

//-------------------------------IsolatedTokenAppModule---------------------------------

// 这个 Provider 所属模块没有导入 FeatureFlagsModule，因此看不到其配置 token。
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

//----------------------------RepeatedForRootAppModule-----------------------------------

// 两个消费者模块分别配置 FeatureFlagsModule，预期各自保留自己的配置。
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

//-------------------------------------DynamicReExportAppModule---------------------------------------

// CoreModule 配置一次动态模块，并通过模块类重新导出。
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

describe('Dynamic module configuration', () => {
  it('injects forRoot options through a useValue token', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/feature-flags').expect(200).expect({ beta: true, legacy: false });
    } finally {
      await app.close();
    }
  });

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
