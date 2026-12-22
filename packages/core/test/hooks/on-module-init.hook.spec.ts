import { OnModuleInit } from '@nestjs/common';
import { callModuleInitHook } from '../../hooks/on-module-init.hook.js';
import { NestContainer } from '../../injector/container.js';
import { Module } from '../../injector/module.js';

class SampleProvider implements OnModuleInit {
  onModuleInit() {}
}

class SampleModule implements OnModuleInit {
  onModuleInit() {}
}

class WithoutHookProvider {}

describe('OnModuleInit', () => {
  let moduleRef: Module;
  let sampleProvider: SampleProvider;

  beforeEach(() => {
    sampleProvider = new SampleProvider();
    moduleRef = new Module(SampleModule, new NestContainer());

    const moduleWrapperRef = moduleRef.getProviderByKey(SampleModule);
    moduleWrapperRef.instance = new SampleModule();

    moduleRef.addProvider({
      provide: SampleProvider,
      useValue: sampleProvider,
    });
    moduleRef.addProvider({
      provide: WithoutHookProvider,
      useValue: new WithoutHookProvider(),
    });
  });

  describe('callModuleInitHook', () => {
    it('should call "onModuleInit" hook for the entire module', async () => {
      const hookSpy = vi.spyOn(sampleProvider, 'onModuleInit');
      await callModuleInitHook(moduleRef);

      expect(hookSpy).toHaveBeenCalled();
    });

    it('should call "onModuleInit" once for an instance shared by several modules', async () => {
      class OtherSampleModule {}
      const otherModuleRef = new Module(OtherSampleModule, new NestContainer());
      otherModuleRef.addProvider({
        provide: 'SHARED_PROVIDER',
        useValue: sampleProvider,
      });
      const hookSpy = vi.spyOn(sampleProvider, 'onModuleInit');
      const calledInstances = new Set<unknown>();

      await callModuleInitHook(moduleRef, calledInstances);
      await callModuleInitHook(otherModuleRef, calledInstances);

      expect(hookSpy).toHaveBeenCalledTimes(1);
    });

    it('should call "onModuleInit" once for an instance given to several providers', async () => {
      moduleRef.addProvider({
        provide: 'SAMPLE_PROVIDER_ALIAS',
        useValue: sampleProvider,
      });
      const hookSpy = vi.spyOn(sampleProvider, 'onModuleInit');
      await callModuleInitHook(moduleRef);

      expect(hookSpy).toHaveBeenCalledTimes(1);
    });
  });
});
