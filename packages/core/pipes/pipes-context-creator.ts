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
  PIPES_METADATA,
  type Controller,
  isEmpty,
  isFunction,
} from '@nestjs/common/internal';
import type { PipeTransform, Type } from '@nestjs/common';

export class PipesContextCreator extends ContextCreator {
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
    moduleKey: string,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): PipeTransform[] {
    this.moduleContext = moduleKey;
    return this.createContext(
      instance,
      callback,
      PIPES_METADATA,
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
        (pipe: any) => pipe && (isFunction(pipe) || isFunction(pipe.transform)),
      )
      .map(pipe => this.getPipeInstance(pipe, contextId, inquirerId))
      .filter(pipe => !!pipe && pipe.transform && isFunction(pipe.transform))
      .toArray() as R;
  }

  public getPipeInstance(
    pipe: Function | PipeTransform,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): PipeTransform | null {
    if (!isFunction(pipe)) {
      return pipe;
    }
    const instanceWrapper = this.getInstanceByMetatype(pipe as Type<unknown>);
    if (!instanceWrapper) {
      return this.pickEnhancer<PipeTransform>(pipe, null, 'transform');
    }
    const instanceHost = instanceWrapper.getInstanceByContextId(
      this.getContextId(contextId, instanceWrapper),
      inquirerId,
    );
    const enhancer = this.pickEnhancer<PipeTransform>(
      pipe,
      instanceHost && instanceHost.instance,
      'transform',
    );
    // Nest constructed the bound class, and neither the instance nor the
    // class can run as a pipe. A request-scoped or transient pipe outside of
    // its context is only a placeholder whose constructor never ran, and a
    // class that resolves to no provider (a host outside of every module)
    // is skipped as before.
    if (instanceHost?.isConstructorCalled) {
      assertEnhancer(enhancer, 'pipe', describeEnhancer(pipe));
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
    const globalPipes = this.config.getGlobalPipes() as T;
    // Module-scoped pipes run after the global ones and before any
    // `@UsePipes()` metadata (see `ContextCreator#createContext`).
    const modulePipes = this.config.getModulePipes(this.moduleContext) as T;
    if (contextId === STATIC_CONTEXT && !inquirerId) {
      return globalPipes.concat(modulePipes) as T;
    }
    const resolveScopedPipes = (wrappers: InstanceWrapper[]) =>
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
            assertEnhancer(host.instance, 'pipe');
          }
          return host.instance;
        })
        .toArray();

    // Global enhancers (static and request-scoped) run before the
    // module-scoped ones, matching the order against `@UsePipes()`.
    return globalPipes.concat(
      resolveScopedPipes(this.config.getGlobalRequestPipes()) as T,
      modulePipes,
      resolveScopedPipes(
        this.config.getModuleRequestPipes(this.moduleContext),
      ) as T,
    ) as T;
  }

  public setModuleContext(context: string) {
    this.moduleContext = context;
  }
}
