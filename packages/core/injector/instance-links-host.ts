import type { InjectionToken } from '@nestjs/common';
import { UnknownElementException } from '../errors/exceptions/unknown-element.exception.js';
import type { NestContainer } from './container.js';
import type { InstanceWrapper } from './instance-wrapper.js';
import type { Module } from './module.js';
import { isFunction } from '@nestjs/common/internal';

type HostCollection = 'providers' | 'controllers' | 'injectables';

export interface InstanceLink<T = any> {
  token: InjectionToken;
  wrapperRef: InstanceWrapper<T>;
  collection: Map<any, InstanceWrapper>;
  moduleId: string;
}

/**
 * How many times modules were added to or removed from each container after
 * its bootstrap (see `LazyModuleLoader`), so that the links are indexed again.
 */
const moduleRevisions = new WeakMap<object, number>();
/**
 * Modules whose lazy load is still running, left out of the links until it
 * is done (see `LazyModuleLoader`).
 */
const modulesInLazyLoad = new WeakSet<Module>();
const instanceLinksHosts = new WeakMap<NestContainer, InstanceLinksHost>();

/**
 * @internal
 */
export function setModulesInLazyLoad(
  modules: Iterable<Module>,
  isLoading: boolean,
) {
  for (const moduleRef of modules) {
    if (isLoading) {
      modulesInLazyLoad.add(moduleRef);
    } else {
      modulesInLazyLoad.delete(moduleRef);
    }
  }
}

/**
 * @internal
 */
export function invalidateInstanceLinks(modules: object) {
  moduleRevisions.set(modules, (moduleRevisions.get(modules) ?? 0) + 1);
}

/**
 * Returns the links of a container. Its module references (one per module) and
 * application contexts share them: links of their own would take memory for
 * every instance of the application, for each of them.
 *
 * @internal
 */
export function getInstanceLinksHost(
  container: NestContainer,
): InstanceLinksHost {
  let instanceLinksHost = instanceLinksHosts.get(container);
  if (instanceLinksHost) {
    instanceLinksHost.refresh();
  } else {
    instanceLinksHost = new InstanceLinksHost(container);
    instanceLinksHosts.set(container, instanceLinksHost);
  }
  return instanceLinksHost;
}

export class InstanceLinksHost {
  private readonly instanceLinks = new Map<InjectionToken, InstanceLink[]>();
  private revision: number | undefined;
  private instancesCount: number;

  constructor(private readonly container: NestContainer) {
    this.initialize();
  }

  get<T = any>(token: InjectionToken): InstanceLink<T>;
  get<T = any>(
    token: InjectionToken,
    options?: { moduleId?: string; each?: boolean },
  ): InstanceLink<T> | Array<InstanceLink<T>>;
  get<T = any>(
    token: InjectionToken,
    options: { moduleId?: string; each?: boolean } = {},
  ): InstanceLink<T> | Array<InstanceLink<T>> {
    if (this.revision !== moduleRevisions.get(this.container.getModules())) {
      this.instanceLinks.clear();
      this.initialize();
    }
    const instanceLinksForGivenToken = this.instanceLinks.get(token);

    if (!instanceLinksForGivenToken) {
      throw new UnknownElementException(this.getInstanceNameByToken(token));
    }

    if (options.each) {
      return instanceLinksForGivenToken;
    }

    const instanceLink = options.moduleId
      ? instanceLinksForGivenToken.find(
          item => item.moduleId === options.moduleId,
        )
      : instanceLinksForGivenToken[instanceLinksForGivenToken.length - 1];

    if (!instanceLink) {
      throw new UnknownElementException(this.getInstanceNameByToken(token));
    }
    return instanceLink;
  }

  /**
   * Indexes the links again if instances were registered since, e.g. the mocks
   * of a testing module.
   */
  refresh() {
    if (this.instancesCount !== this.countInstances()) {
      this.instanceLinks.clear();
      this.initialize();
    }
  }

  private initialize() {
    const modules = this.container.getModules();
    this.revision = moduleRevisions.get(modules);
    this.instancesCount = this.countInstances();
    modules.forEach(moduleRef => {
      if (modulesInLazyLoad.has(moduleRef)) {
        return;
      }
      const { providers, injectables, controllers } = moduleRef;
      providers.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'providers'),
      );
      injectables.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'injectables'),
      );
      controllers.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'controllers'),
      );
    });
  }

  private countInstances(): number {
    let count = 0;
    this.container.getModules().forEach(moduleRef => {
      const { providers, injectables, controllers } = moduleRef;
      count += providers.size + injectables.size + controllers.size;
    });
    return count;
  }

  private addLink(
    wrapper: InstanceWrapper,
    token: InjectionToken,
    moduleRef: Module,
    collectionName: HostCollection,
  ) {
    const instanceLink: InstanceLink = {
      moduleId: moduleRef.id,
      wrapperRef: wrapper,
      collection: moduleRef[collectionName],
      token,
    };
    const existingLinks = this.instanceLinks.get(token);
    if (!existingLinks) {
      this.instanceLinks.set(token, [instanceLink]);
    } else {
      existingLinks.push(instanceLink);
    }
  }

  private getInstanceNameByToken(token: InjectionToken): string {
    return isFunction(token) ? (token as Function)?.name : (token as string);
  }
}
