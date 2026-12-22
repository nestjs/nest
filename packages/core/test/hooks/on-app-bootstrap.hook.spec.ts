import { OnApplicationBootstrap } from '@nestjs/common';
import { callModuleBootstrapHook } from '../../hooks/on-app-bootstrap.hook.js';
import { NestContainer } from '../../injector/container.js';
import { Module } from '../../injector/module.js';

class SampleProvider implements OnApplicationBootstrap {
  onApplicationBootstrap() {}
}

class SampleModule implements OnApplicationBootstrap {
  onApplicationBootstrap() {}
}

class WithoutHookProvider {}

describe('OnApplicationBootstrap', () => {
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

  describe('callModuleBootstrapHook', () => {
    it('should call "onApplicationBootstrap" hook for the entire module', async () => {
      const hookSpy = vi.spyOn(sampleProvider, 'onApplicationBootstrap');
      await callModuleBootstrapHook(moduleRef);

      expect(hookSpy).toHaveBeenCalled();
    });

    it('should call "onApplicationBootstrap" once for an instance shared by several modules', async () => {
      class OtherSampleModule {}
      const otherModuleRef = new Module(OtherSampleModule, new NestContainer());
      otherModuleRef.addProvider({
        provide: 'SHARED_PROVIDER',
        useValue: sampleProvider,
      });
      const hookSpy = vi.spyOn(sampleProvider, 'onApplicationBootstrap');
      const calledInstances = new Set<unknown>();

      await callModuleBootstrapHook(moduleRef, calledInstances);
      await callModuleBootstrapHook(otherModuleRef, calledInstances);

      expect(hookSpy).toHaveBeenCalledTimes(1);
    });
  });
});
