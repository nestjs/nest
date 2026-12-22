import { NestContainer } from '../../injector/container.js';
import { Module } from '../../injector/module.js';
import { getInstancesSharedWithPreviousModules } from '../../hooks/utils/get-instances-shared-with-previous-modules.js';

describe('getInstancesSharedWithPreviousModules', () => {
  class FirstModule {}
  class SecondModule {}

  let firstModule: Module;
  let secondModule: Module;
  let shared: object;

  beforeEach(() => {
    const container = new NestContainer();
    firstModule = new Module(FirstModule, container);
    secondModule = new Module(SecondModule, container);

    shared = {};
    firstModule.addProvider({ provide: 'SHARED', useValue: shared });
    secondModule.addProvider({ provide: 'SHARED_ALIAS', useValue: shared });
    secondModule.addProvider({ provide: 'OWN', useValue: {} });
  });

  it('should return the instances that a previous module holds as well', () => {
    const sharedInstances = getInstancesSharedWithPreviousModules([
      firstModule,
      secondModule,
    ]);

    expect(sharedInstances.get(firstModule)).toEqual(new Set());
    expect([...sharedInstances.get(secondModule)!]).toEqual([shared]);
    expect([...sharedInstances.get(secondModule)!][0]).toBe(shared);
  });

  it('should follow the order of the modules', () => {
    const sharedInstances = getInstancesSharedWithPreviousModules([
      secondModule,
      firstModule,
    ]);

    expect(sharedInstances.get(secondModule)!.size).toBe(0);
    expect(sharedInstances.get(firstModule)!.has(shared)).toBe(true);
  });

  it('should not return an instance that only one module holds, under several tokens', () => {
    firstModule.addProvider({ provide: 'SHARED_AGAIN', useValue: shared });

    const sharedInstances = getInstancesSharedWithPreviousModules([
      firstModule,
    ]);

    expect(sharedInstances.get(firstModule)!.size).toBe(0);
  });
});
