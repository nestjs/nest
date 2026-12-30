import {
  type CustomDecorator,
  flatten,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { isFunction } from '@nestjs/common/internal';
import { uid } from 'uid';
import { getClassRef } from '../helpers/class-ref-registry.js';
import { InstanceWrapper } from '../injector/instance-wrapper.js';
import { Module } from '../injector/module.js';
import { ModulesContainer } from '../injector/modules-container.js';
import { DiscoverableMetaHostCollection } from './discoverable-meta-host-collection.js';

/**
 * @publicApi
 */
export interface FilterByInclude {
  /**
   * List of modules to include (whitelist) into the discovery process.
   */
  include?: Function[];
}

/**
 * @publicApi
 */
export interface FilterByMetadataKey {
  /**
   * A key to filter controllers and providers by.
   * Only instance wrappers with the specified metadata key will be returned.
   */
  metadataKey?: string;
}

/**
 * @publicApi
 */
export type DiscoveryOptions = FilterByInclude | FilterByMetadataKey;

/**
 * @publicApi
 */
export type DiscoverableDecorator<T> = ((opts?: T) => CustomDecorator) & {
  KEY: string;
};

/**
 * @publicApi
 */
@Injectable()
export class DiscoveryService {
  constructor(private readonly modulesContainer: ModulesContainer) {}

  /**
   * Creates a decorator that can be used to decorate classes and methods with metadata.
   * The decorator will also add the class to the collection of discoverable classes (by metadata key).
   * Decorated classes can be discovered using the `getProviders` and `getControllers` methods.
   * @returns A decorator function.
   */
  static createDecorator<T>(): DiscoverableDecorator<T> {
    const metadataKey = uid(21);
    const decoratorFn =
      (opts: T) =>
      (target: object | Function, key?: string | symbol, descriptor?: any) => {
        if (!descriptor) {
          DiscoverableMetaHostCollection.addClassMetaHostLink(
            target as Function,
            metadataKey,
          );
        }
        SetMetadata(metadataKey, opts ?? {})(target, key!, descriptor);
      };

    decoratorFn.KEY = metadataKey;
    return decoratorFn as DiscoverableDecorator<T>;
  }

  /**
   * Returns an array of instance wrappers (providers).
   * Depending on the options, the array will contain either all providers or only providers with the specified metadata key.
   * @param options Discovery options.
   * @param modules Restricts discovery to these modules, including when filtering by metadata key.
   * @returns An array of instance wrappers (providers).
   */
  public getProviders(
    options: DiscoveryOptions = {},
    modules?: Module[],
  ): InstanceWrapper[] {
    if ('metadataKey' in options) {
      const providers = DiscoverableMetaHostCollection.getProvidersByMetaKey(
        this.modulesContainer,
        options.metadataKey!,
      );
      return this.filterByModules(providers, modules);
    }

    const providers = (modules ?? this.getModules(options)).map(item => [
      ...item.providers.values(),
    ]);
    return flatten(providers);
  }

  /**
   * Returns an array of instance wrappers (controllers).
   * Depending on the options, the array will contain either all controllers or only controllers with the specified metadata key.
   * @param options Discovery options.
   * @param modules Restricts discovery to these modules, including when filtering by metadata key.
   * @returns An array of instance wrappers (controllers).
   */
  public getControllers(
    options: DiscoveryOptions = {},
    modules?: Module[],
  ): InstanceWrapper[] {
    if ('metadataKey' in options) {
      const controllers =
        DiscoverableMetaHostCollection.getControllersByMetaKey(
          this.modulesContainer,
          options.metadataKey!,
        );
      return this.filterByModules(controllers, modules);
    }

    const controllers = (modules ?? this.getModules(options)).map(item => [
      ...item.controllers.values(),
    ]);
    return flatten(controllers);
  }

  /**
   * Retrieves metadata from the specified instance wrapper.
   * @param decorator The decorator to retrieve metadata of.
   * @param instanceWrapper Reference to the instance wrapper.
   * @param methodKey An optional method key to retrieve metadata from.
   * @returns Discovered metadata.
   */
  public getMetadataByDecorator<T extends DiscoverableDecorator<any>>(
    decorator: T,
    instanceWrapper: InstanceWrapper,
    methodKey?: string,
  ): T extends DiscoverableDecorator<infer R> ? R | undefined : T | undefined {
    if (methodKey) {
      const method = instanceWrapper.instance?.[methodKey];
      return isFunction(method)
        ? Reflect.getMetadata(decorator.KEY, method)
        : undefined!;
    }

    // A mixin helper can overwrite the "constructor" of the instance's
    // prototype, so the class comes from the class-ref registry
    const { instance, metatype } = instanceWrapper;
    const clsRef =
      (instance == null ? undefined : getClassRef(instance)) ?? metatype;
    // A value provider has no class when it is "null", "undefined" or an
    // object without a prototype (e.g., the namespace object of an ES module)
    return isFunction(clsRef)
      ? Reflect.getMetadata(decorator.KEY, clsRef)
      : undefined!;
  }

  /**
   * Returns a list of modules to be used for discovery.
   */
  protected getModules(options: DiscoveryOptions = {}): Module[] {
    const includeInOpts = 'include' in options;
    if (!includeInOpts) {
      const moduleRefs = [...this.modulesContainer.values()];
      return moduleRefs;
    }
    const whitelisted = this.includeWhitelisted(options.include!);
    return whitelisted;
  }

  private filterByModules(wrappers: Set<InstanceWrapper>, modules?: Module[]) {
    if (!modules) {
      return Array.from(wrappers);
    }
    const moduleSet = new Set(modules);
    return Array.from(wrappers).filter(
      wrapper => wrapper.host && moduleSet.has(wrapper.host),
    );
  }

  private includeWhitelisted(include: Function[]): Module[] {
    const moduleRefs = [...this.modulesContainer.values()];
    return moduleRefs.filter(({ metatype }) =>
      include.some(item => item === metatype),
    );
  }
}
