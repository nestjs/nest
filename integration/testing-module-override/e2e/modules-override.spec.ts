import {
  Controller,
  DynamicModule,
  forwardRef,
  Global,
  Injectable,
  Module,
  Type,
} from '@nestjs/common';
import { LazyModuleLoader } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { AModule, AProvider } from '../circular-dependency/a.module.js';
import { BModule, BProvider } from '../circular-dependency/b.module.js';

describe('Modules overriding', () => {
  describe('Top-level module', () => {
    @Controller()
    class ControllerOverwritten {}

    @Module({
      controllers: [ControllerOverwritten],
    })
    class ModuleToBeOverwritten {}

    @Controller()
    class ControllerOverride {}

    @Module({
      controllers: [ControllerOverride],
    })
    class ModuleOverride {}

    let testingModule: TestingModule;

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [ModuleToBeOverwritten],
      })
        .overrideModule(ModuleToBeOverwritten)
        .useModule(ModuleOverride)
        .compile();
    });

    it('should override top-level modules using testing module builder', () => {
      expect(() =>
        testingModule.get<ControllerOverwritten>(ControllerOverwritten),
      ).toThrow();
      expect(
        testingModule.get<ControllerOverride>(ControllerOverride),
      ).toBeInstanceOf(ControllerOverride);
    });
  });

  describe('Dynamic module', () => {
    @Controller()
    class ControllerOverwritten {}

    @Module({})
    class DynamicModuleToBeOverwritten {}

    const dynamicModuleOverwritten: DynamicModule = {
      module: DynamicModuleToBeOverwritten,
      controllers: [ControllerOverwritten],
    };

    @Controller()
    class ControllerOverride {}

    @Module({})
    class DynamicModuleOverride {}

    const dynamicModuleOverride: DynamicModule = {
      module: DynamicModuleOverride,
      controllers: [ControllerOverride],
    };

    let testingModule: TestingModule;

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [dynamicModuleOverwritten],
      })
        .overrideModule(dynamicModuleOverwritten)
        .useModule(dynamicModuleOverride)
        .compile();
    });

    it('should override dynamic modules using testing module builder', () => {
      expect(() =>
        testingModule.get<ControllerOverwritten>(ControllerOverwritten),
      ).toThrow();
      expect(
        testingModule.get<ControllerOverride>(ControllerOverride),
      ).toBeInstanceOf(ControllerOverride);
    });
  });

  describe('Circular dependency module', () => {
    let testingModule: TestingModule;

    @Injectable()
    class CProvider {}

    @Module({
      providers: [CProvider],
    })
    class CModule {}

    @Injectable()
    class BProviderOverride {}

    @Module({
      imports: [forwardRef(() => AModule), forwardRef(() => CModule)],
      providers: [BProviderOverride],
      exports: [BProviderOverride],
    })
    class BModuleOverride {}

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [AModule],
      })
        .overrideModule(BModule)
        .useModule(BModuleOverride)
        .compile();
    });

    it('should override top-level modules using testing module builder', () => {
      expect(testingModule.get<AProvider>(AProvider)).toBeInstanceOf(AProvider);
      expect(() => testingModule.get<BProvider>(BProvider)).toThrow();
      expect(testingModule.get<CProvider>(CProvider)).toBeInstanceOf(CProvider);
      expect(
        testingModule.get<BProviderOverride>(BProviderOverride),
      ).toBeInstanceOf(BProviderOverride);
    });
  });

  describe('Nested module', () => {
    let testingModule: TestingModule;

    @Controller()
    class OverwrittenNestedModuleController {}

    @Module({
      controllers: [OverwrittenNestedModuleController],
    })
    class OverwrittenNestedModule {}

    @Controller()
    class OverrideNestedModuleController {}

    @Module({
      controllers: [OverrideNestedModuleController],
    })
    class OverrideNestedModule {}

    @Module({
      imports: [OverwrittenNestedModule],
    })
    class AppModule {}

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideModule(OverwrittenNestedModule)
        .useModule(OverrideNestedModule)
        .compile();
    });

    it('should override nested modules using testing module builder', () => {
      expect(
        testingModule.get<OverrideNestedModuleController>(
          OverrideNestedModuleController,
        ),
      ).toBeInstanceOf(OverrideNestedModuleController);
      expect(() =>
        testingModule.get<OverwrittenNestedModuleController>(
          OverwrittenNestedModuleController,
        ),
      ).toThrow();
    });
  });

  describe('Lazy-loaded module', () => {
    let testingModule: TestingModule;

    @Injectable()
    class OverwrittenLazyProvider {
      value() {
        return 'overwritten lazy';
      }
    }

    @Module({
      providers: [
        {
          provide: 'LAZY_PROVIDER',
          useClass: OverwrittenLazyProvider,
        },
      ],
    })
    class OverwrittenLazyModule {}

    @Injectable()
    class OverrideLazyProvider {
      value() {
        return 'override lazy';
      }
    }

    @Module({
      providers: [
        {
          provide: 'LAZY_PROVIDER',
          useClass: OverrideLazyProvider,
        },
      ],
    })
    class OverrideLazyModule {}

    @Injectable()
    class AppService {
      constructor(private lazyModuleLoader: LazyModuleLoader) {}

      async value() {
        const moduleRef = await this.lazyModuleLoader.load(
          () => OverwrittenLazyModule,
        );
        return moduleRef.get('LAZY_PROVIDER').value();
      }
    }

    @Module({
      imports: [],
      providers: [AppService],
    })
    class AppModule {}

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideModule(OverwrittenLazyModule)
        .useModule(OverrideLazyModule)
        .compile();
    });

    it('should override lazy loaded modules using testing module builder', async () => {
      const result = await testingModule.get<AppService>(AppService).value();
      expect(result).toBe('override lazy');
    });
  });

  describe('Global module', () => {
    let testingModule: TestingModule;

    @Injectable()
    class OverwrittenProvider {
      value() {
        return 'overwritten lazy';
      }
    }

    @Global()
    @Module({
      providers: [OverwrittenProvider],
      exports: [OverwrittenProvider],
    })
    class OverwrittenModule {}

    @Injectable()
    class OverrideProvider {
      value() {
        return 'override lazy';
      }
    }

    @Global()
    @Module({
      providers: [OverrideProvider],
      exports: [OverrideProvider],
    })
    class OverrideModule {}

    beforeEach(async () => {
      testingModule = await Test.createTestingModule({
        imports: [OverwrittenModule],
      })
        .overrideModule(OverwrittenModule)
        .useModule(OverrideModule)
        .compile();
    });

    it('should override global modules using testing module builder', () => {
      expect(
        testingModule.get<OverrideProvider>(OverrideProvider),
      ).toBeInstanceOf(OverrideProvider);
      expect(() =>
        testingModule.get<OverwrittenProvider>(OverwrittenProvider),
      ).toThrow();
    });
  });

  describe('Re-exported module', () => {
    @Injectable()
    class OverwrittenProvider {
      value() {
        return 'overwritten';
      }
    }

    @Module({
      providers: [OverwrittenProvider],
      exports: [OverwrittenProvider],
    })
    class OverwrittenModule {}

    @Injectable()
    class OverrideProvider {
      value() {
        return 'override';
      }
    }

    @Module({
      providers: [{ provide: OverwrittenProvider, useClass: OverrideProvider }],
      exports: [OverwrittenProvider],
    })
    class OverrideModule {}

    @Injectable()
    class ConsumerProvider {
      constructor(public readonly provider: OverwrittenProvider) {}
    }

    const createTestingModule = (reExportingModule: Type) => {
      @Module({
        imports: [reExportingModule],
        providers: [ConsumerProvider],
      })
      class ConsumerModule {}

      return Test.createTestingModule({
        imports: [ConsumerModule],
      })
        .overrideModule(OverwrittenModule)
        .useModule(OverrideModule)
        .compile();
    };

    it('should override a module that another module re-exports', async () => {
      @Module({
        imports: [OverwrittenModule],
        exports: [OverwrittenModule],
      })
      class ReExportingModule {}

      const testingModule = await createTestingModule(ReExportingModule);

      expect(
        testingModule.get(ConsumerProvider, { strict: false }).provider.value(),
      ).toBe('override');
    });

    it('should override a module that another module re-exports through a forward reference', async () => {
      @Module({
        imports: [forwardRef(() => OverwrittenModule)],
        exports: [forwardRef(() => OverwrittenModule)],
      })
      class ReExportingModule {}

      const testingModule = await createTestingModule(ReExportingModule);

      expect(
        testingModule.get(ConsumerProvider, { strict: false }).provider.value(),
      ).toBe('override');
    });

    it('should override a module that a lazy loaded module re-exports', async () => {
      @Module({
        imports: [OverwrittenModule],
        exports: [OverwrittenModule],
      })
      class ReExportingModule {}

      @Module({
        imports: [ReExportingModule],
        providers: [ConsumerProvider],
      })
      class LazyConsumerModule {}

      const testingModule = await Test.createTestingModule({})
        .overrideModule(OverwrittenModule)
        .useModule(OverrideModule)
        .compile();

      const moduleRef = await testingModule
        .get(LazyModuleLoader)
        .load(() => LazyConsumerModule);

      expect(moduleRef.get(ConsumerProvider).provider.value()).toBe('override');
    });
  });
});
