import { InjectionToken } from '@nestjs/common';
import { InstanceWrapper } from '../../injector/instance-wrapper.js';

export function getInstancesGroupedByHierarchyLevel(
  ...collections: Array<
    | Map<InjectionToken, InstanceWrapper>
    | Array<[InjectionToken, InstanceWrapper]>
  >
): Map<number, unknown[]> {
  // One instance can be exposed under several tokens (a factory that returns
  // another provider, or one value given to several providers), and its
  // hooks are called once, as for an alias (`useExisting`): at the lowest
  // level it is found at
  const levelByInstance = new Map<unknown, number>();
  const addInstance = (instance: unknown, level: number) => {
    const knownLevel = levelByInstance.get(instance);
    if (knownLevel === undefined || level < knownLevel) {
      levelByInstance.set(instance, level);
    }
  };

  for (const collection of collections) {
    for (const [_, wrapper] of collection) {
      if (!wrapper.isDependencyTreeStatic()) {
        continue;
      }

      const level = wrapper.hierarchyLevel;
      if (wrapper.isTransient) {
        wrapper
          .getStaticTransientInstances()
          .filter(i => !!i)
          .forEach(i => addInstance(i.instance, level));
        continue;
      }

      if (wrapper.instance) {
        addInstance(wrapper.instance, level);
      }
    }
  }

  const groupedByHierarchyLevel = new Map<number, unknown[]>();
  for (const [instance, level] of levelByInstance) {
    if (!groupedByHierarchyLevel.has(level)) {
      groupedByHierarchyLevel.set(level, []);
    }
    groupedByHierarchyLevel.get(level)!.push(instance);
  }

  return groupedByHierarchyLevel;
}
