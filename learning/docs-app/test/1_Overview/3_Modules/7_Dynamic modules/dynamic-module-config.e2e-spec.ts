import { Controller, Get, Inject, Injectable, Module, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const FEATURE_FLAGS = 'FEATURE_FLAGS';
type FeatureFlags = Record<string, boolean>;

const configuredFlags: FeatureFlags = {
  beta: true,
  legacy: false,
};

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
});
