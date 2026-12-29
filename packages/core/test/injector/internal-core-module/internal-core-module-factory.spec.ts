import { ClassProvider, FactoryProvider } from '@nestjs/common';
import { ExternalContextCreator } from '../../../helpers/external-context-creator.js';
import { HttpAdapterHost } from '../../../helpers/http-adapter-host.js';
import { LazyModuleLoader, ModulesContainer } from '../../../injector/index.js';
import { NestContainer } from '../../../injector/container.js';
import { InternalCoreModule } from '../../../injector/internal-core-module/internal-core-module.js';
import { InternalCoreModuleFactory } from '../../../injector/internal-core-module/internal-core-module-factory.js';
import { Injector } from '../../../injector/injector.js';
import { SerializedGraph } from '../../../inspector/serialized-graph.js';

describe('InternalCoreModuleFactory', () => {
  it('should return the internal core module definition', () => {
    const moduleDefinition = InternalCoreModuleFactory.create(
      new NestContainer(),
      null!,
      null!,
      null!,
      null!,
    );

    expect(moduleDefinition.module).toBe(InternalCoreModule);

    const providedInjectables = moduleDefinition.providers!.map(
      item => (item as ClassProvider | FactoryProvider).provide,
    );
    expect(providedInjectables).toEqual([
      ExternalContextCreator,
      ModulesContainer,
      HttpAdapterHost,
      LazyModuleLoader,
      SerializedGraph,
    ]);

    const lazyModuleLoaderProvider = moduleDefinition.providers!.find(
      item => (item as FactoryProvider)?.provide === LazyModuleLoader,
    ) as FactoryProvider;
    expect(lazyModuleLoaderProvider.useFactory()).toBeInstanceOf(
      LazyModuleLoader,
    );
  });

  describe('the injector of LazyModuleLoader', () => {
    const createLazyModuleLoader = (container: NestContainer) => {
      const { providers } = InternalCoreModuleFactory.create(
        container,
        null!,
        null!,
        null!,
        null!,
      );
      const provider = providers!.find(
        item => (item as FactoryProvider).provide === LazyModuleLoader,
      ) as FactoryProvider;
      return provider.useFactory() as LazyModuleLoader;
    };

    it('should be the one registered on the container', () => {
      const container = new NestContainer();
      const injector = new Injector();
      container.setLazyInjector(injector);

      const loader = createLazyModuleLoader(container);

      expect(loader['instanceLoader']['injector']).toBe(injector);
    });

    it('should be a new one when none is registered', () => {
      const loader = createLazyModuleLoader(new NestContainer());

      expect(loader['instanceLoader']['injector'].constructor).toBe(Injector);
    });
  });
});
