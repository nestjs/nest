import { Module } from '../../injector/module.js';
import { getInstancesGroupedByHierarchyLevel } from './get-instances-grouped-by-hierarchy-level.js';

/**
 * Returns, for each module, the instances that a module before it in the list
 * holds as well (e.g. a factory that returns a provider of an imported module).
 *
 * Given the modules in the order they are initialized in, these are the
 * instances to skip when the modules are shut down in the reverse order: they
 * are shut down with the module that initialized them, once every module that
 * may still use them has been.
 *
 * @param modules The modules, in the order they are initialized in
 */
export function getInstancesSharedWithPreviousModules(
  modules: Module[],
): Map<Module, Set<unknown>> {
  const knownInstances = new Set<unknown>();
  const sharedInstancesByModule = new Map<Module, Set<unknown>>();

  for (const moduleRef of modules) {
    const [[, moduleClassHost], ...providers] =
      moduleRef.getNonAliasProviders();
    const groupedInstances = getInstancesGroupedByHierarchyLevel(
      moduleRef.controllers,
      moduleRef.injectables,
      moduleRef.middlewares,
      providers,
    );
    const instances = new Set(Array.from(groupedInstances.values()).flat());
    if (moduleClassHost.instance && moduleClassHost.isDependencyTreeStatic()) {
      instances.add(moduleClassHost.instance);
    }

    const sharedInstances = new Set<unknown>();
    for (const instance of instances) {
      if (knownInstances.has(instance)) {
        sharedInstances.add(instance);
      } else {
        knownInstances.add(instance);
      }
    }
    sharedInstancesByModule.set(moduleRef, sharedInstances);
  }

  return sharedInstancesByModule;
}
