import type {
  ArgumentMetadata,
  ContextType,
  PipeTransform,
  PreRequestHook,
} from '@nestjs/common';
import {
  type Controller,
  CUSTOM_ROUTE_ARGS_METADATA,
  isEmptyArray,
  isObject,
  PARAMTYPES_METADATA,
} from '@nestjs/common/internal';
import type { ApplicationConfig, ContextId } from '@nestjs/core';
import {
  ContextUtils,
  type ExecutionContextHost,
  FORBIDDEN_MESSAGE,
  type GuardsConsumer,
  type GuardsContextCreator,
  HandlerMetadataStorage,
  type InterceptorsConsumer,
  type InterceptorsContextCreator,
  type ParamProperties,
  type ParamsMetadata,
  type PipesConsumer,
  type PipesContextCreator,
  STATIC_CONTEXT,
} from '@nestjs/core/internal';
import { AsyncResource } from 'async_hooks';
import { defer, isObservable, Observable, ReplaySubject, Subject } from 'rxjs';
import { PARAM_ARGS_METADATA } from '../constants.js';
import { RpcException } from '../exceptions/index.js';
import { RpcParamsFactory } from '../factories/rpc-params-factory.js';
import { ExceptionFiltersContext } from './exception-filters-context.js';
import {
  DEFAULT_CALLBACK_METADATA,
  DEFAULT_GRPC_CALLBACK_METADATA,
} from './rpc-metadata-constants.js';
import { RpcProxy } from './rpc-proxy.js';

/**
 * Notifiers that emit once the handler itself has returned (or resolved to)
 * an Observable, keyed by the context (the second argument) it was called
 * with. Only kept when interceptors or pre-request hooks hand back an
 * Observable in place of its result.
 */
const handlerObservableNotifiers = new WeakMap<object, Subject<void>>();

/**
 * Returns a notifier that emits once the handler called with `context` has
 * returned (or resolved to) an Observable. Returns `undefined` when the
 * result of the handler is not wrapped by interceptors or pre-request hooks,
 * which leaves the caller to look at it directly.
 */
export function getHandlerObservableNotifier(
  context: unknown,
): Observable<void> | undefined {
  return isObject(context)
    ? handlerObservableNotifiers.get(context)
    : undefined;
}

type RpcParamProperties = ParamProperties & { metatype?: any };
export interface RpcHandlerMetadata {
  argsLength: number;
  paramtypes: any[];
  getParamsMetadata: (
    moduleKey: string,
    contextId?: ContextId,
    inquirerId?: string,
  ) => RpcParamProperties[];
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as PromiseLike<unknown>).then === 'function';

export class RpcContextCreator {
  private readonly contextUtils = new ContextUtils();
  private readonly rpcParamsFactory = new RpcParamsFactory();
  private readonly handlerMetadataStorage =
    new HandlerMetadataStorage<RpcHandlerMetadata>();

  constructor(
    private readonly rpcProxy: RpcProxy,
    private readonly exceptionFiltersContext: ExceptionFiltersContext,
    private readonly pipesContextCreator: PipesContextCreator,
    private readonly pipesConsumer: PipesConsumer,
    private readonly guardsContextCreator: GuardsContextCreator,
    private readonly guardsConsumer: GuardsConsumer,
    private readonly interceptorsContextCreator: InterceptorsContextCreator,
    private readonly interceptorsConsumer: InterceptorsConsumer,
    private readonly applicationConfig?: ApplicationConfig,
  ) {}

  public create<T extends ParamsMetadata = ParamsMetadata>(
    instance: Controller,
    callback: (...args: unknown[]) => Observable<any>,
    moduleKey: string,
    methodName: string,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
    defaultCallMetadata: Record<string, any> = DEFAULT_CALLBACK_METADATA,
    reportUnhandledErrors = false,
  ): (...args: any[]) => Promise<Observable<any>> {
    const contextType: ContextType = 'rpc';
    const { argsLength, paramtypes, getParamsMetadata } = this.getMetadata<T>(
      instance,
      methodName,
      defaultCallMetadata,
      contextType,
    );

    const exceptionHandler = this.exceptionFiltersContext.create(
      instance,
      callback,
      moduleKey,
      contextId,
      inquirerId,
    );
    const pipes = this.pipesContextCreator.create(
      instance,
      callback,
      moduleKey,
      contextId,
      inquirerId,
    );
    const guards = this.guardsContextCreator.create(
      instance,
      callback,
      moduleKey,
      contextId,
      inquirerId,
    );
    const interceptors = this.interceptorsContextCreator.create(
      instance,
      callback,
      moduleKey,
      contextId,
      inquirerId,
    );

    const paramsMetadata = getParamsMetadata(moduleKey, contextId, inquirerId);
    const paramsOptions = paramsMetadata
      ? this.contextUtils.mergeParamsMetatypes(paramsMetadata, paramtypes)
      : [];
    // Optional call, as an older "@nestjs/core" may not implement it
    this.contextUtils.warnOnMissingParamtypes?.(
      instance,
      methodName,
      paramtypes,
      pipes,
      paramsOptions,
    );
    const fnApplyPipes = this.createPipesFn(pipes, paramsOptions);

    const fnCanActivate = this.createGuardsFn(
      guards,
      instance,
      callback,
      contextType,
    );

    const handler =
      (
        initialArgs: unknown[],
        args: unknown[],
        handlerObservable$?: Subject<void>,
      ) =>
      async () => {
        const pendingPipes = fnApplyPipes && fnApplyPipes(initialArgs, ...args);
        pendingPipes && (await pendingPipes);
        const result = callback.apply(
          instance,
          fnApplyPipes ? initialArgs : args,
        );
        handlerObservable$ &&
          this.notifyIfObservable(result, handlerObservable$);
        return result;
      };

    const preRequestHooks =
      this.applicationConfig?.getGlobalPreRequestHooks() ?? [];
    // Interceptors and pre-request hooks always hand back an Observable, so
    // whether the handler itself returned one can only be observed where it
    // runs. Transports read it with "getHandlerObservableNotifier".
    const isResultWrapped =
      !isEmptyArray(interceptors) || preRequestHooks.length > 0;

    const targetCallback = async (...args: unknown[]) => {
      const initialArgs = this.contextUtils.createNullArray(argsLength);
      const handlerObservable$ = isResultWrapped
        ? this.attachHandlerObservableNotifier(args[1])
        : undefined;

      const executePipeline = async () => {
        fnCanActivate && (await fnCanActivate(args));
        return this.interceptorsConsumer.intercept(
          interceptors,
          args,
          instance,
          callback,
          handler(initialArgs, args, handlerObservable$),
          contextType,
        ) as Promise<Observable<unknown>>;
      };

      if (preRequestHooks.length === 0) {
        return executePipeline();
      }

      // The context factory resolves the class through the class-ref
      // registry, as the guards and interceptors do
      const executionContext = this.contextUtils.getContextFactory(
        contextType,
        instance,
        callback,
      )(args);

      // With no interceptors registered, `InterceptorsConsumer#intercept`
      // resolves to whatever the handler returned rather than to an observable,
      // so the result has to be wrapped rather than merged.
      // `InterceptorsConsumer#transformDeferred` does exactly that, and also
      // skips subscribing the producer once the consumer has unsubscribed.
      const pipelineObs: Observable<unknown> = defer(() =>
        this.interceptorsConsumer.transformDeferred(executePipeline),
      );

      // Each hook gets a "next" bound to the hook behind it, so a hook that
      // calls it again (e.g., to retry) runs the remaining hooks again. The
      // transport subscribes to the result later, in another async context,
      // so every result is tied to the context (e.g., an AsyncLocalStorage
      // store) that is current when it is handed back, as "CallHandler#handle"
      // does for interceptors.
      const runHook = (index: number): Observable<unknown> =>
        bindAsyncScope(
          index >= preRequestHooks.length
            ? pipelineObs
            : preRequestHooks[index](executionContext, () =>
                runHook(index + 1),
              ),
        );

      return runHook(0);
    };
    // The exception filters run in the scope as well, so they see a store a
    // guard entered (see runInMessageScope)
    return runInMessageScope(
      this.rpcProxy.create(
        targetCallback,
        exceptionHandler,
        reportUnhandledErrors,
        // The gRPC server awaits the promises itself, as it stops reading the
        // requests of a call while its responses wait
        defaultCallMetadata !== DEFAULT_GRPC_CALLBACK_METADATA,
      ),
    );
  }

  public reflectCallbackParamtypes(
    instance: Controller,
    callback: (...args: unknown[]) => unknown,
  ): unknown[] {
    return Reflect.getMetadata(PARAMTYPES_METADATA, instance, callback.name);
  }

  public createGuardsFn<TContext extends string = ContextType>(
    guards: any[],
    instance: Controller,
    callback: (...args: unknown[]) => unknown,
    contextType?: TContext,
  ): Function | null {
    const canActivateFn = async (args: any[]) => {
      const canActivate = await this.guardsConsumer.tryActivate<TContext>(
        guards,
        args,
        instance,
        callback,
        contextType,
      );
      if (!canActivate) {
        throw new RpcException(FORBIDDEN_MESSAGE);
      }
    };
    return guards.length ? canActivateFn : null;
  }

  public getMetadata<TMetadata, TContext extends ContextType = ContextType>(
    instance: Controller,
    methodName: string,
    defaultCallMetadata: Record<string, any>,
    contextType: TContext,
  ): RpcHandlerMetadata {
    const cacheMetadata = this.handlerMetadataStorage.get(instance, methodName);
    if (cacheMetadata) {
      return cacheMetadata;
    }
    const metadata =
      this.contextUtils.reflectCallbackMetadata<TMetadata>(
        instance,
        methodName,
        PARAM_ARGS_METADATA,
      ) || defaultCallMetadata;
    const keys = Object.keys(metadata);
    const argsLength = this.contextUtils.getArgumentsLength(keys, metadata);
    const paramtypes = this.contextUtils.reflectCallbackParamtypes(
      instance,
      methodName,
    );
    const contextFactory = this.contextUtils.getContextFactory(
      contextType,
      instance,
      instance[methodName],
    );
    const getParamsMetadata = (
      moduleKey: string,
      contextId = STATIC_CONTEXT,
      inquirerId?: string,
    ) =>
      this.exchangeKeysForValues(
        keys,
        metadata,
        moduleKey,
        this.rpcParamsFactory,
        contextFactory,
        contextId,
        inquirerId,
      );

    const handlerMetadata: RpcHandlerMetadata = {
      argsLength,
      paramtypes,
      getParamsMetadata,
    };
    this.handlerMetadataStorage.set(instance, methodName, handlerMetadata);
    return handlerMetadata;
  }

  public exchangeKeysForValues<TMetadata = any>(
    keys: string[],
    metadata: TMetadata,
    moduleContext: string,
    paramsFactory: RpcParamsFactory,
    contextFactory: (args: unknown[]) => ExecutionContextHost,
    contextId = STATIC_CONTEXT,
    inquirerId?: string,
  ): ParamProperties[] {
    this.pipesContextCreator.setModuleContext(moduleContext);

    return keys.map(key => {
      const { index, data, pipes: pipesCollection, schema } = metadata[key];
      const pipes = this.pipesContextCreator.createConcreteContext(
        pipesCollection,
        contextId,
        inquirerId,
      );
      const type = this.contextUtils.mapParamType(key);

      if (key.includes(CUSTOM_ROUTE_ARGS_METADATA)) {
        const { factory } = metadata[key];
        const customExtractValue = this.contextUtils.getCustomFactory(
          factory,
          data,
          contextFactory,
        );
        return {
          index,
          extractValue: customExtractValue,
          type,
          data,
          pipes,
          schema,
        };
      }
      const numericType = Number(type);
      const extractValue = (...args: unknown[]) =>
        paramsFactory.exchangeKeyForValue(numericType, data, args);

      return { index, extractValue, type: numericType, data, pipes, schema };
    });
  }

  public createPipesFn(
    pipes: PipeTransform[],
    paramsOptions: (ParamProperties & { metatype?: unknown })[],
  ):
    | ((args: unknown[], ...params: unknown[]) => Promise<unknown> | undefined)
    | null {
    if (!paramsOptions.length) {
      return null;
    }
    // Which pipes a param runs through is fixed for the handler, so it is
    // worked out once here rather than on every call.
    const params = paramsOptions.map(
      ({
        index,
        extractValue,
        type,
        data,
        metatype,
        pipes: paramPipes,
        schema,
      }) => ({
        index,
        extractValue,
        metadata: { metatype, type, data, schema } as ArgumentMetadata,
        pipes: pipes.concat(paramPipes),
      }),
    );

    const applyPipes = async (
      args: unknown[],
      param: (typeof params)[number],
      value: unknown,
    ) => {
      args[param.index] = await this.getParamValue(
        value,
        param.metadata,
        param.pipes,
      );
    };

    const settle = async (pending: Promise<void>[]) => {
      try {
        await Promise.all(pending);
      } catch (err) {
        // The pipes of the other parameters are still running. Answering now
        // would let the transport take the message as handled while their
        // work goes on, so a client could have any number of them running by
        // sending messages that fail fast.
        await Promise.allSettled(pending);
        throw err;
      }
    };

    return (args: unknown[], ...extractArgs: unknown[]) => {
      // A value no pipe runs on is final once extracted and needs no promise,
      // unless it is a thenable, which getParamValue() has always settled.
      // The rest, and any extractor that throws, go through one
      // Promise.all() in param order, as before.
      let pending: Promise<void>[] | undefined;
      for (let i = 0; i < params.length; i++) {
        const param = params[i];
        try {
          const value = param.extractValue(...extractArgs);
          if (param.pipes.length > 0 || isThenable(value)) {
            (pending ??= []).push(applyPipes(args, param, value));
          } else {
            args[param.index] = value;
          }
        } catch (err) {
          (pending ??= []).push(Promise.reject(err));
        }
      }
      return pending && settle(pending);
    };
  }

  public async getParamValue<T>(
    value: T,
    metadata: ArgumentMetadata,
    pipes: PipeTransform[],
  ): Promise<any> {
    return isEmptyArray(pipes)
      ? value
      : this.pipesConsumer.apply(value, metadata, pipes);
  }

  /**
   * Returns the notifier of the context, which all the handlers called with
   * it share (e.g. the event handlers of one pattern).
   */
  private attachHandlerObservableNotifier(
    context: unknown,
  ): Subject<void> | undefined {
    if (!isObject(context)) {
      return undefined;
    }
    let handlerObservable$ = handlerObservableNotifiers.get(context);
    if (!handlerObservable$) {
      handlerObservable$ = new ReplaySubject<void>(1);
      handlerObservableNotifiers.set(context, handlerObservable$);
    }
    return handlerObservable$;
  }

  private notifyIfObservable(
    result: unknown,
    handlerObservable$: Subject<void>,
  ) {
    if (isObservable(result)) {
      handlerObservable$.next();
    } else if (result instanceof Promise) {
      // Only native promises are observed: calling `then()` on an arbitrary
      // thenable (e.g. a lazy query builder) could repeat its side effects.
      // This extra reaction leaves the handler's own promise chain untouched.
      result.then(
        value => isObservable(value) && handlerObservable$.next(),
        () => undefined,
      );
    }
  }
}

/**
 * Subscribes to the source within the async context (with every
 * AsyncLocalStorage store) that is current when this function is called. Kept
 * local, rather than imported from "@nestjs/core", so an older core still
 * works. A source that is not an Observable is handed back untouched.
 */
function bindAsyncScope<T>(source: Observable<T>): Observable<T> {
  if (!isObservable(source)) {
    return source;
  }
  const resource = new AsyncResource('pre-request-hook-scope');
  return new Observable<T>(subscriber =>
    resource.runInAsyncScope(() => source.subscribe(subscriber)),
  );
}

/**
 * Runs a message (pre-request hooks, guards, interceptors, pipes, the handler
 * and the exception filters) in an async scope of its own. With the
 * async_hooks-based AsyncLocalStorage (the default before Node.js 24), a store
 * that a guard enters with `enterWith()` before its first await would
 * otherwise stay current for the next message on some transports (e.g.
 * NATS), whichever client sent it. Stores entered before the message (e.g. by
 * the transport) are still seen in it, and the result is subscribed to in the
 * scope, so a handler that returns a lazy Observable still sees a store a
 * guard entered.
 */
function runInMessageScope<T extends (...args: any[]) => Promise<any>>(
  fn: T,
): T {
  return ((...args: Parameters<T>) =>
    new AsyncResource('nest-rpc-message').runInAsyncScope(() =>
      fn(...args).then(bindAsyncScope),
    )) as T;
}
