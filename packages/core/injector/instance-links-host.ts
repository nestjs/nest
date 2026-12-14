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

export class InstanceLinksHost {
  private readonly instanceLinks = new Map<InjectionToken, InstanceLink[]>();
  private revision: number | undefined;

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

  private initialize() {
    const modules = this.container.getModules();
    this.revision = moduleRevisions.get(modules);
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
