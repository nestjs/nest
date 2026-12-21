import { ModulesContainer, NestContainer } from '../../injector/index.js';
import { Module } from '../../injector/module.js';
import { Routes } from '../../router/interfaces/index.js';
import {
  RouterModule,
  ROUTES,
  targetModulesByContainer,
} from '../../router/router-module.js';

class TestModuleClass {}

describe('RouterModule', () => {
  const routes: Routes = [{ path: 'test', module: TestModuleClass }];

  describe('register', () => {
    it('should return a dynamic module with routes registered as a provider', () => {
      expect(RouterModule.register(routes)).toEqual({
        module: RouterModule,
        providers: [
          {
            provide: ROUTES,
            useValue: routes,
          },
        ],
      });
    });
  });
  describe('when instantiated', () => {
    it('should scan the container once and keep the first module for each type', () => {
      class OtherModule {}
      const nest = new NestContainer(null!);
      const first = new Module(TestModuleClass, nest);
      const duplicate = new Module(TestModuleClass, nest);
      const other = new Module(OtherModule, nest);
      const container = new ModulesContainer([
        ['first', first],
        ['duplicate', duplicate],
        ['other', other],
      ]);
      const values = vi.spyOn(container, 'values');

      new RouterModule(container, [
        { path: 'test', module: TestModuleClass },
        { path: 'other', module: OtherModule },
      ]);

      const targets = targetModulesByContainer.get(container)!;
      expect(targets.has(first)).toBe(true);
      expect(targets.has(duplicate)).toBe(false);
      expect(targets.has(other)).toBe(true);
      expect(values).toHaveBeenCalledTimes(1);
    });

    it('should update the "targetModulesByContainer" weak map', () => {
      const moduleRef = new Module(TestModuleClass, new NestContainer(null!));
      const container = new ModulesContainer([
        [TestModuleClass.name, moduleRef],
      ]);

      new RouterModule(container, routes);

      class NotRegisteredModuleClass {}

      new RouterModule(container, [
        {
          path: 'random',
          module: NotRegisteredModuleClass,
        },
      ]);

      expect(targetModulesByContainer.get(container)!.has(moduleRef)).toBe(
        true,
      );
    });
  });
});
