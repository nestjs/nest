import { Logger } from '@nestjs/common';
import type { BeforeApplicationShutdown } from '@nestjs/common';
import { isFunction, isNil } from '@nestjs/common/internal';
import { iterate } from 'iterare';
import { Module } from '../injector/module.js';
import { getInstancesGroupedByHierarchyLevel } from './utils/get-instances-grouped-by-hierarchy-level.js';
import { getSortedHierarchyLevels } from './utils/get-sorted-hierarchy-levels.js';

/**
 * Checks if the given instance has the `beforeApplicationShutdown` function
 *
 * @param instance The instance which should be checked
 */
function hasBeforeApplicationShutdownHook(
  instance: unknown,
): instance is BeforeApplicationShutdown {
  return isFunction(
    (instance as BeforeApplicationShutdown).beforeApplicationShutdown,
  );
}

/**
 * Calls the given instances
 */
function callOperator(instances: unknown[], signal?: string): Promise<any>[] {
  return iterate(instances)
    .filter(instance => !isNil(instance))
    .filter(hasBeforeApplicationShutdownHook)
    .map(async instance =>
      (instance as any as BeforeApplicationShutdown).beforeApplicationShutdown(
        signal,
      ),
    )
    .toArray();
}

/**
 * Calls the `beforeApplicationShutdown` function on the module and its children
 * (providers / controllers).
 *
 * @param moduleRef The module which will be initialized
 * @param signal The signal which caused the shutdown
 * @param skippedInstances The instances whose hook is not called here, e.g.
 * as it is called along with another module
 */
export async function callBeforeAppShutdownHook(
  moduleRef: Module,
  signal?: string,
  skippedInstances: Set<unknown> = new Set(),
): Promise<void> {
  const providers = moduleRef.getNonAliasProviders();
  const [_, moduleClassHost] = providers.shift()!;
  const groupedInstances = getInstancesGroupedByHierarchyLevel(
    moduleRef.controllers,
    moduleRef.injectables,
    moduleRef.middlewares,
    providers,
  );

  const levels = getSortedHierarchyLevels(groupedInstances, 'DESC');
  for (const level of levels) {
    const instances = groupedInstances
      .get(level)!
      .filter(instance => !skippedInstances.has(instance));
    for (const instance of instances) {
      skippedInstances.add(instance);
    }
    const results = await Promise.allSettled(callOperator(instances, signal));
    results
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      )
      .forEach(result =>
        Logger.error(result.reason, (result.reason as Error)?.stack),
      );
  }
  const moduleClassInstance = moduleClassHost.instance;
  if (
    moduleClassInstance &&
    hasBeforeApplicationShutdownHook(moduleClassInstance) &&
    moduleClassHost.isDependencyTreeStatic() &&
    !skippedInstances.has(moduleClassInstance)
  ) {
    skippedInstances.add(moduleClassInstance);
    try {
      await moduleClassInstance.beforeApplicationShutdown(signal);
    } catch (err) {
      Logger.error(err, (err as Error)?.stack);
    }
  }
}
