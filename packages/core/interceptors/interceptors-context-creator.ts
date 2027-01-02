import { iterate } from 'iterare';
import { ApplicationConfig } from '../application-config.js';
import {
  assertEnhancer,
  describeEnhancer,
} from '../helpers/assert-enhancer.js';
import { ContextCreator } from '../helpers/context-creator.js';
import { STATIC_CONTEXT } from '../injector/constants.js';
import { NestContainer } from '../injector/container.js';
import { InstanceWrapper } from '../injector/instance-wrapper.js';
import {
  INTERCEPTORS_METADATA,
  type Controller,
  isEmpty,
  isFunction,
} from '@nestjs/common/internal';
import type { NestInterceptor, Type } from '@nestjs/common';

export class InterceptorsContextCreator extends ContextCreator {
  private moduleContext: string;

  constructor(
    private readonly container: NestContainer,
    private readonly config?: ApplicationConfig,
  ) {
    super();
  }

  public create(
    instance: Controller,
    callback: (...args: unknown[]) => unknown,
    module: string,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): NestInterceptor[] {
    this.moduleContext = module;
    return this.createContext(
      instance,
      callback,
      INTERCEPTORS_METADATA,
      contextId,
      inquirerId,
    );
  }

  public createConcreteContext<T extends any[], R extends any[]>(
    metadata: T,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): R {
    if (isEmpty(metadata)) {
      return [] as any[] as R;
    }
    return iterate(metadata)
      .filter(
        interceptor =>
          interceptor &&
          (isFunction(interceptor) || isFunction(interceptor.intercept)),
      )
      .map(interceptor =>
        this.getInterceptorInstance(interceptor, contextId, inquirerId)!,
      )
      .filter((interceptor: NestInterceptor) =>
        interceptor ? isFunction(interceptor.intercept) : false,
      )
      .toArray() as R;
  }

  public getInterceptorInstance(
    metatype: Function | NestInterceptor,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): NestInterceptor | null {
    if (!isFunction(metatype)) {
      return metatype;
    }
    const instanceWrapper = this.getInstanceByMetatype(
      metatype as Type<unknown>,
    );
    if (!instanceWrapper) {
      return this.pickEnhancer<NestInterceptor>(metatype, null, 'intercept');
    }
    const instanceHost = instanceWrapper.getInstanceByContextId(
      this.getContextId(contextId, instanceWrapper),
      inquirerId,
    );
    const enhancer = this.pickEnhancer<NestInterceptor>(
      metatype,
      instanceHost && instanceHost.instance,
      'intercept',
    );
    // Nest constructed the bound class, and neither the instance nor the
    // class can run as a interceptor. A request-scoped or transient interceptor outside of
    // its context is only a placeholder whose constructor never ran, and a
    // class that resolves to no provider (a host outside of every module)
    // is skipped as before.
    if (instanceHost?.isConstructorCalled) {
      assertEnhancer(enhancer, 'interceptor', describeEnhancer(metatype));
    }
    return enhancer;
  }

  public getInstanceByMetatype(
    metatype: Type<unknown>,
  ): InstanceWrapper | undefined {
    if (!this.moduleContext) {
      return;
    }
    const collection = this.container.getModules();
    const moduleRef = collection.get(this.moduleContext);
    if (!moduleRef) {
      return;
    }
    return moduleRef.injectables.get(metatype);
  }

  public getGlobalMetadata<T extends unknown[]>(
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): T {
    if (!this.config) {
      return [] as unknown[] as T;
    }
    const globalInterceptors = this.config.getGlobalInterceptors() as T;
    // Module-scoped interceptors run after the global ones and before any
    // `@UseInterceptors()` metadata (see `ContextCreator#createContext`).
    const moduleInterceptors = this.config.getModuleInterceptors(
      this.moduleContext,
    ) as T;
    if (contextId === STATIC_CONTEXT && !inquirerId) {
      return globalInterceptors.concat(moduleInterceptors) as T;
    }
    const resolveScopedInterceptors = (wrappers: InstanceWrapper[]) =>
      iterate(wrappers)
        .map(wrapper =>
          wrapper.getInstanceByContextId(
            this.getContextId(contextId, wrapper),
            inquirerId,
          ),
        )
        .filter(host => !!host)
        .map(host => {
          // A scoped instance only exists here, once per context
          if (host.isConstructorCalled) {
            assertEnhancer(host.instance, 'interceptor');
          }
          return host.instance;
        })
        .toArray();

    // Global enhancers (static and request-scoped) run before the
    // module-scoped ones, matching the order against `@UseInterceptors()`.
    return globalInterceptors.concat(
      resolveScopedInterceptors(
        this.config.getGlobalRequestInterceptors(),
      ) as T,
      moduleInterceptors,
      resolveScopedInterceptors(
        this.config.getModuleRequestInterceptors(this.moduleContext),
      ) as T,
    ) as T;
  }
}
