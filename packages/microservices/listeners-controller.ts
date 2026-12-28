import {
  catchError,
  defaultIfEmpty,
  forkJoin,
  from as fromPromise,
  isObservable,
  map,
  mergeMap,
  Observable,
  ObservedValueOf,
  of,
} from 'rxjs';
import { IClientProxyFactory } from './client/client-proxy-factory.js';
import { ClientsContainer } from './container.js';
import { ExceptionFiltersContext } from './context/exception-filters-context.js';
import { RequestContextHost } from './context/request-context-host.js';
import { RpcContextCreator } from './context/rpc-context-creator.js';
import { handleExceptionFilterFailure } from './context/rpc-proxy.js';
import {
  DEFAULT_CALLBACK_METADATA,
  DEFAULT_GRPC_CALLBACK_METADATA,
} from './context/rpc-metadata-constants.js';
import { BaseRpcContext } from './ctx-host/base-rpc.context.js';
import { Transport } from './enums/index.js';
import { RpcExceptionsHandler } from './exceptions/rpc-exceptions-handler.js';
import {
  MessageHandler,
  PatternMetadata,
  RequestContext,
} from './interfaces/index.js';
import { MicroserviceEntrypointMetadata } from './interfaces/microservice-entrypoint-metadata.interface.js';
import {
  EventOrMessageListenerDefinition,
  ListenerMetadataExplorer,
} from './listener-metadata-explorer.js';
import { ServerGrpc } from './server/index.js';
import { Server } from './server/server.js';
import { type Controller, isUndefined } from '@nestjs/common/internal';
import {
  ContextIdFactory,
  type NestContainer,
  type ContextId,
  type GraphInspector,
  MetadataScanner,
} from '@nestjs/core';
import {
  ExecutionContextHost,
  STATIC_CONTEXT,
  type Injector,
  type InstanceWrapper,
  type Module,
  REQUEST_CONTEXT_ID,
} from '@nestjs/core/internal';

type SettledHandlerResult =
  { hasFailed: false; value: unknown } | { hasFailed: true; error: unknown };

/**
 * Contexts in which `REQUEST` is only the payload of a durable handler. The
 * first handler after it that is not durable registers the RPC context itself.
 */
const payloadOnlyContexts = new WeakSet<ContextId>();

export class ListenersController {
  private readonly metadataExplorer = new ListenerMetadataExplorer(
    new MetadataScanner(),
  );

  constructor(
    private readonly clientsContainer: ClientsContainer,
    private readonly contextCreator: RpcContextCreator,
    private readonly container: NestContainer,
    private readonly injector: Injector,
    private readonly clientFactory: IClientProxyFactory,
    private readonly exceptionFiltersContext: ExceptionFiltersContext,
    private readonly graphInspector: GraphInspector,
  ) {}

  public registerPatternHandlers(
    instanceWrapper: InstanceWrapper<Controller>,
    serverInstance: Server,
    moduleKey: string,
  ) {
    const { instance } = instanceWrapper;

    const isStatic = instanceWrapper.isDependencyTreeStatic();
    const patternHandlers = this.metadataExplorer.explore(instance);
    const moduleRef = this.container.getModuleByKey(moduleKey);
    const defaultCallMetadata =
      serverInstance instanceof ServerGrpc
        ? DEFAULT_GRPC_CALLBACK_METADATA
        : DEFAULT_CALLBACK_METADATA;

    patternHandlers
      .filter(
        ({ transport }) =>
          isUndefined(transport) ||
          isUndefined(serverInstance.transportId) ||
          transport === serverInstance.transportId,
      )
      .flatMap(handler =>
        handler.patterns.map(pattern => ({
          ...handler,
          patterns: [pattern],
        })),
      )
      .forEach((definition: EventOrMessageListenerDefinition) => {
        const {
          patterns: [pattern],
          targetCallback,
          methodKey,
          extras,
          isEventHandler,
        } = definition;

        this.insertEntrypointDefinition(
          instanceWrapper,
          definition,
          serverInstance.transportId!,
        );

        if (isStatic) {
          const proxy = this.contextCreator.create(
            instance,
            targetCallback,
            moduleKey,
            methodKey,
            STATIC_CONTEXT,
            instanceWrapper.id,
            defaultCallMetadata,
            isEventHandler && !serverInstance.propagatesEventHandlerErrors,
          );
          if (isEventHandler) {
            const eventHandler: MessageHandler = async (...args: unknown[]) => {
              const originalArgs = args;
              const [dataOrContextHost] = originalArgs;
              if (dataOrContextHost instanceof RequestContextHost) {
                args = args.slice(1, args.length);
              }
              const returnValue = proxy(...args);
              return this.forkJoinHandlersIfAttached(
                returnValue,
                originalArgs,
                eventHandler,
              );
            };
            return serverInstance.addHandler(
              pattern,
              eventHandler,
              isEventHandler,
              extras,
            );
          } else {
            return serverInstance.addHandler(
              pattern,
              proxy,
              isEventHandler,
              extras,
            );
          }
        }
        const asyncHandler = this.createRequestScopedHandler(
          instanceWrapper,
          pattern,
          moduleRef!,
          moduleKey,
          methodKey,
          defaultCallMetadata,
          isEventHandler,
          isEventHandler && !serverInstance.propagatesEventHandlerErrors,
        );
        serverInstance.addHandler(
          pattern,
          asyncHandler,
          isEventHandler,
          extras,
        );
      });
  }

  public insertEntrypointDefinition(
    instanceWrapper: InstanceWrapper,
    definition: EventOrMessageListenerDefinition,
    transportId: Transport | symbol,
  ) {
    this.graphInspector.insertEntrypointDefinition<MicroserviceEntrypointMetadata>(
      {
        type: 'microservice',
        methodName: definition.methodKey,
        className: instanceWrapper.metatype?.name as string,
        classNodeId: instanceWrapper.id,
        metadata: {
          key: definition.patterns.toString(),
          transportId:
            typeof transportId === 'number'
              ? (Transport[transportId] as keyof typeof Transport)
              : transportId,
          patterns: definition.patterns,
          isEventHandler: definition.isEventHandler,
          extras: definition.extras,
        },
      },
      instanceWrapper.id,
    );
  }

  public forkJoinHandlersIfAttached(
    currentReturnValue: Promise<unknown> | Observable<unknown>,
    originalArgs: unknown[],
    handlerRef: MessageHandler,
  ) {
    if (handlerRef.next) {
      const returnedValueWrapper = handlerRef.next(
        ...(originalArgs as Parameters<MessageHandler>),
      );
      // `forkJoin` unsubscribes the other sources as soon as one completes
      // empty or errors, which would cancel the sibling handlers. Each handler
      // settles on its own instead, and an error fails the join only once
      // every handler has finished.
      return forkJoin({
        current: this.settleHandlerResult(currentReturnValue),
        next: this.settleHandlerResult(returnedValueWrapper),
      }).pipe(
        map(({ current, next }) => {
          if (current.hasFailed) {
            throw current.error;
          }
          if (next.hasFailed) {
            throw next.error;
          }
          return { current: current.value, next: next.value };
        }),
      );
    }
    return currentReturnValue;
  }

  private settleHandlerResult(
    resultOrDeferred: Promise<unknown> | Observable<unknown>,
  ): Observable<SettledHandlerResult> {
    if (resultOrDeferred instanceof Promise) {
      // The handler is running already, but the join only observes its
      // promise once a transport subscribes to it, which it may never do
      // (ServerTCP does not for a peer that is gone). The promise rejects with
      // what an exception filter threw, which no filter has handled.
      resultOrDeferred = resultOrDeferred.catch(handleExceptionFilterFailure);
    }
    return this.transformToObservable(resultOrDeferred).pipe(
      defaultIfEmpty(undefined),
      map((value): SettledHandlerResult => ({ hasFailed: false, value })),
      catchError(error => of<SettledHandlerResult>({ hasFailed: true, error })),
    );
  }

  public assignClientsToProperties(instance: Controller) {
    for (const {
      property,
      metadata,
    } of this.metadataExplorer.scanForClientHooks(instance)) {
      const client = this.clientFactory.create(metadata);
      this.clientsContainer.addClient(client);

      this.assignClientToInstance(instance, property, client);
    }
  }

  public assignClientToInstance<T = any>(
    instance: Controller,
    property: string,
    client: T,
  ) {
    Reflect.set(instance, property, client);
  }

  public createRequestScopedHandler(
    wrapper: InstanceWrapper,
    pattern: PatternMetadata,
    moduleRef: Module,
    moduleKey: string,
    methodKey: string,
    defaultCallMetadata: Record<string, any> = DEFAULT_CALLBACK_METADATA,
    isEventHandler = false,
    reportUnhandledErrors = false,
  ) {
    const collection = moduleRef.controllers;
    const { instance } = wrapper;

    const isTreeDurable = wrapper.isDependencyTreeDurable();
    // Kept per controller and pattern, not per handler function: controllers
    // that inherit the handler from a base class can declare different filters
    let exceptionFilter: RpcExceptionsHandler | undefined;

    const requestScopedHandler: MessageHandler = async (...args: unknown[]) => {
      const originalArgs = [...args];
      let contextId: ContextId | undefined;
      try {
        let [dataOrContextHost] = args;
        if (dataOrContextHost instanceof RequestContextHost) {
          contextId = this.getContextId(dataOrContextHost, isTreeDurable);
          args.shift();
        } else {
          const [data, reqCtx] = args;
          const request = RequestContextHost.create(
            pattern,
            data,
            reqCtx as BaseRpcContext,
          );
          contextId = this.getContextId(request, isTreeDurable);
          dataOrContextHost = request;
        }

        const contextInstance = await this.injector.loadPerContext(
          instance,
          moduleRef,
          collection,
          contextId,
        );
        const proxy = this.contextCreator.create(
          contextInstance,
          contextInstance[methodKey],
          moduleKey,
          methodKey,
          contextId,
          wrapper.id,
          defaultCallMetadata,
          reportUnhandledErrors,
        );

        const returnValue = proxy(...args);
        if (isEventHandler) {
          return this.forkJoinHandlersIfAttached(
            returnValue,
            [dataOrContextHost, ...args],
            requestScopedHandler,
          );
        }
        return returnValue;
      } catch (err) {
        const scopedExceptionFilter =
          contextId &&
          (await this.createScopedExceptionFilter(
            wrapper,
            moduleKey,
            methodKey,
            contextId,
          ));
        exceptionFilter ??= this.exceptionFiltersContext.create(
          instance,
          instance[methodKey],
          moduleKey,
        );
        const host = new ExecutionContextHost(args);
        host.setType('rpc');
        const returnValue = (scopedExceptionFilter || exceptionFilter).handle(
          err,
          host,
          reportUnhandledErrors,
        );
        if (isEventHandler) {
          return this.forkJoinHandlersIfAttached(
            returnValue,
            originalArgs,
            requestScopedHandler,
          );
        }
        return returnValue;
      }
    };
    return requestScopedHandler;
  }

  /**
   * Creates the exception filters of a controller that failed to resolve for
   * a context. Request-scoped and transient filters, the global ones
   * included, only exist per context, where they are created after the
   * controller, so the filters for the static context leave them out. Only
   * the filters are created here, so that a guard or an interceptor that
   * depends on what failed does not get in the way. When one of them fails
   * to resolve as well, the filters for the static context are left to
   * handle the error.
   */
  private async createScopedExceptionFilter(
    wrapper: InstanceWrapper,
    moduleKey: string,
    methodKey: string,
    contextId: ContextId,
  ): Promise<RpcExceptionsHandler | undefined> {
    const filters = (wrapper.getEnhancersMetadata() ?? []).filter(
      enhancer => enhancer.subtype === 'filter',
    );
    try {
      await this.injector.loadEnhancersPerContext(
        wrapper,
        contextId,
        wrapper,
        filters,
      );
      return this.exceptionFiltersContext.create(
        wrapper.instance,
        wrapper.instance[methodKey],
        moduleKey,
        contextId,
        wrapper.id,
      );
    } catch {
      return undefined;
    }
  }

  private getContextId<T extends RequestContext = any>(
    request: T,
    isTreeDurable: boolean,
  ): ContextId {
    const contextId = ContextIdFactory.getByRequest(request);
    const isFirstHandler = !request[REQUEST_CONTEXT_ID as any];
    if (isFirstHandler) {
      Object.defineProperty(request, REQUEST_CONTEXT_ID, {
        value: contextId,
        enumerable: false,
        writable: false,
        configurable: false,
      });
    }
    if (isTreeDurable) {
      if (isFirstHandler) {
        payloadOnlyContexts.add(contextId);
        this.container.registerRequestProvider(contextId.payload, contextId);
      }
      return contextId;
    }
    const isPayloadOnly = payloadOnlyContexts.delete(contextId);
    if (isFirstHandler || isPayloadOnly) {
      this.container.registerRequestProvider(
        Object.assign(request, contextId.payload),
        contextId,
      );
    }
    return contextId;
  }

  public transformToObservable<T>(
    resultOrDeferred: Observable<T> | Promise<T>,
  ): Observable<T>;
  public transformToObservable<T>(
    resultOrDeferred: T,
  ): never extends Observable<ObservedValueOf<T>>
    ? Observable<T>
    : Observable<ObservedValueOf<T>>;
  public transformToObservable(resultOrDeferred: any) {
    if (resultOrDeferred instanceof Promise) {
      return fromPromise(resultOrDeferred).pipe(
        mergeMap(val => (isObservable(val) ? val : of(val))),
      );
    }

    if (isObservable(resultOrDeferred)) {
      return resultOrDeferred;
    }

    return of(resultOrDeferred);
  }
}
