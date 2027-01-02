import { iterate } from 'iterare';
import { ApplicationConfig } from '../application-config.js';
import { STATIC_CONTEXT } from '../injector/constants.js';
import { NestContainer } from '../injector/container.js';
import { InstanceWrapper } from '../injector/instance-wrapper.js';
import { RouterProxyCallback } from '../router/router-proxy.js';
import { BaseExceptionFilterContext } from './base-exception-filter-context.js';
import { ExternalExceptionsHandler } from './external-exceptions-handler.js';
import {
  EXCEPTION_FILTERS_METADATA,
  type Controller,
  type ExceptionFilterMetadata,
  isEmptyArray,
} from '@nestjs/common/internal';

export class ExternalExceptionFilterContext extends BaseExceptionFilterContext {
  constructor(
    container: NestContainer,
    private readonly config?: ApplicationConfig,
  ) {
    super(container);
  }

  public create(
    instance: Controller,
    callback: RouterProxyCallback,
    module: string,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): ExternalExceptionsHandler {
    this.moduleContext = module;

    const exceptionHandler = new ExternalExceptionsHandler();
    const filters = this.createContext<ExceptionFilterMetadata[]>(
      instance,
      callback,
      EXCEPTION_FILTERS_METADATA,
      contextId,
      inquirerId,
    );
    if (isEmptyArray(filters)) {
      return exceptionHandler;
    }
    exceptionHandler.setCustomFilters(filters.reverse());
    return exceptionHandler;
  }

  public getGlobalMetadata<T extends any[]>(
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): T {
    if (!this.config) {
      return [] as any[] as T;
    }
    const globalFilters = this.config.getGlobalFilters() as T;
    // Module-scoped filters run after the global ones (and, after the
    // `reverse()` in `create()`, before them when an exception is handled).
    const moduleFilters = this.config.getModuleFilters(this.moduleContext) as T;
    if (contextId === STATIC_CONTEXT && !inquirerId) {
      return globalFilters.concat(moduleFilters) as T;
    }
    const resolveScopedFilters = (wrappers: InstanceWrapper[]) =>
      iterate(wrappers)
        .map(wrapper => ({
          wrapper,
          host: wrapper.getInstanceByContextId(
            this.getContextId(contextId, wrapper),
            inquirerId,
          ),
        }))
        // e.g. a request-scoped filter that the request did not instantiate
        .filter(
          ({ wrapper, host }) => !!host && this.isInstantiated(wrapper, host),
        )
        .map(({ host }) => host.instance)
        .toArray();

    // Global filters (static and request-scoped) come before the
    // module-scoped ones in this list, so after the `reverse()` in
    // `create()` the module filters handle an exception first.
    return globalFilters.concat(
      resolveScopedFilters(this.config.getGlobalRequestFilters()) as T,
      moduleFilters,
      resolveScopedFilters(
        this.config.getModuleRequestFilters(this.moduleContext),
      ) as T,
    ) as T;
  }
}
