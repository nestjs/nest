import { INestApplication, Injectable, Module } from '@nestjs/common';
import { LazyModuleLoader, ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { EagerService } from '../src/eager.module.js';

@Injectable()
class LateService {}

@Module({ providers: [LateService] })
class LateModule {}

@Injectable()
class FailingService {
  constructor() {
    throw new Error('Failing');
  }
}

@Injectable()
class FailingLazyOnlyService {}

@Module({ providers: [FailingService, FailingLazyOnlyService] })
class FailingLazyModule {}

describe('Lookups of lazy-loaded providers', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('should find a provider of a module loaded after an earlier lookup', async () => {
    const moduleRef = app.get(ModuleRef);
    expect(app.get(EagerService)).toBeInstanceOf(EagerService);
    expect(moduleRef.get(EagerService, { strict: false })).toBeInstanceOf(
      EagerService,
    );

    await app.get(LazyModuleLoader).load(() => LateModule);

    expect(app.get(LateService)).toBeInstanceOf(LateService);
    expect(moduleRef.get(LateService, { strict: false })).toBeInstanceOf(
      LateService,
    );
  });

  it('should not find a provider of a module whose load failed', async () => {
    expect(app.get(EagerService)).toBeInstanceOf(EagerService);

    await expect(
      app.get(LazyModuleLoader).load(() => FailingLazyModule),
    ).rejects.toThrow('Failing');

    expect(() => app.get(FailingLazyOnlyService)).toThrow();
  });
});
