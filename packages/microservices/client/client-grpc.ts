import { createRequire } from 'module';
import { Observable, Subscriber, Subscription } from 'rxjs';
import { GRPC_DEFAULT_PROTO_LOADER, GRPC_DEFAULT_URL } from '../constants.js';
import { GrpcStatus } from '../enums/index.js';
import { InvalidGrpcPackageException } from '../errors/invalid-grpc-package.exception.js';
import { InvalidGrpcServiceException } from '../errors/invalid-grpc-service.exception.js';
import { InvalidProtoDefinitionException } from '../errors/invalid-proto-definition.exception.js';
import { ChannelOptions } from '../external/grpc-options.interface.js';
import { getGrpcPackageDefinition } from '../helpers/index.js';
import { ClientGrpc, GrpcOptions } from '../interfaces/index.js';
import { observeInSubscriberContext } from '../utils/observe-in-subscriber-context.utils.js';
import { hasPacketMetadata } from '../utils/packet-metadata.utils.js';
import { ClientProxy } from './client-proxy.js';
import { Logger } from '@nestjs/common';
import {
  loadPackageSync,
  isFunction,
  isNil,
  isObject,
} from '@nestjs/common/internal';

const GRPC_CANCELLED = 'Cancelled';

/**
 * Values `@grpc/grpc-js` reads after the request: metadata, then call
 * options. It does not skip a nil value: one before a `CallOptions` object
 * hides that object, and one in front of the unary-response callback is
 * taken as the call options and then read as `options.interceptors`.
 */
function getArgumentsAfterRequest(hookedArgs: any[]): any[] {
  return hookedArgs.slice(1).filter(value => !isNil(value));
}

// Header names that apply to one HTTP/2 connection, not to a request
const CONNECTION_HEADERS = new Set([
  'connection',
  'http2-settings',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Throws for a metadata entry that `Metadata#set` accepts but Node.js refuses
 * when the call opens its HTTP/2 stream: a connection-specific header name, a
 * colon after the first character of the name, or a list of values.
 * `@grpc/grpc-js` takes that refusal for a broken connection: it drops the
 * connection every call of the client shares and tries the call again.
 */
function assertSendableMetadataEntry(key: string, value: unknown) {
  const name = key.toLowerCase();
  if (CONNECTION_HEADERS.has(name) || name.indexOf(':') > 0) {
    throw new Error(`Metadata key "${key}" cannot be sent over HTTP/2`);
  }
  if (Array.isArray(value)) {
    throw new Error(`Metadata value for key "${key}" must not be a list`);
  }
}

// To enable type safety for gRPC. This cant be uncommented by default
// because it would require the user to install the @grpc/grpc-js package even if they dont use gRPC
// Otherwise, TypeScript would fail to compile the code.
//
// type GrpcClient = import('@grpc/grpc-js').Client;
// let grpcPackage = {} as typeof import('@grpc/grpc-js');
// let grpcProtoLoaderPackage = {} as typeof import('@grpc/proto-loader');

type GrpcClient = any;
let grpcPackage = {} as any;
let grpcProtoLoaderPackage = {} as any;

/**
 * @publicApi
 */
export class ClientGrpcProxy
  extends ClientProxy<never, never>
  implements ClientGrpc
{
  protected readonly logger = new Logger(ClientProxy.name);
  protected readonly clients = new Map<string, any>();
  protected readonly url: string;
  protected grpcClients: GrpcClient[] = [];

  get status(): never {
    throw new Error(
      'The "status" attribute is not supported by the gRPC transport',
    );
  }

  constructor(protected readonly options: Required<GrpcOptions>['options']) {
    super();
    this.url = this.getOptionsProp(options, 'url') || GRPC_DEFAULT_URL;

    const protoLoader =
      this.getOptionsProp(options, 'protoLoader') || GRPC_DEFAULT_PROTO_LOADER;

    // Loaded synchronously, unlike the packages of the other transports:
    // getService() is synchronous and the clients are created right here.
    // Bundlers such as esbuild cannot follow createRequire(), so applications
    // bundling a gRPC client have to mark these packages as external.
    grpcPackage = loadPackageSync('@grpc/grpc-js', ClientGrpcProxy.name, () =>
      createRequire(import.meta.url)('@grpc/grpc-js'),
    );

    grpcProtoLoaderPackage = loadPackageSync(
      protoLoader,
      ClientGrpcProxy.name,
      () => createRequire(import.meta.url)(protoLoader),
    );

    this.grpcClients = this.createClients();
  }

  public getService<T extends object>(name: string): T {
    const grpcClient = this.getClientByServiceName(name);
    const clientRef = this.getClient(name);
    if (!clientRef) {
      throw new InvalidGrpcServiceException(name);
    }

    const protoMethods = Object.keys(clientRef[name].prototype);
    const grpcService = {} as T;

    protoMethods.forEach(m => {
      grpcService[m] = this.createServiceMethod(grpcClient, m);
    });
    return grpcService;
  }

  public getClientByServiceName<T = unknown>(name: string): T {
    return this.clients.get(name) || this.createClientByServiceName(name);
  }

  public createClientByServiceName(name: string) {
    const clientRef = this.getClient(name);
    if (!clientRef) {
      throw new InvalidGrpcServiceException(name);
    }

    // A copy, so the limits below never reach an object the caller may share
    const channelOptions: ChannelOptions = {
      ...this.options?.channelOptions,
    };
    if (this.options && this.options.maxSendMessageLength) {
      channelOptions['grpc.max_send_message_length'] =
        this.options.maxSendMessageLength;
    }
    if (this.options && this.options.maxReceiveMessageLength) {
      channelOptions['grpc.max_receive_message_length'] =
        this.options.maxReceiveMessageLength;
    }
    if (this.options && this.options.maxMetadataSize) {
      channelOptions['grpc.max_metadata_size'] = this.options.maxMetadataSize;
    }

    const keepaliveOptions = this.getKeepaliveOptions();
    const options: Record<string, string | number> = {
      ...channelOptions,
      ...keepaliveOptions,
    };

    const credentials =
      this.options.credentials || grpcPackage.credentials.createInsecure();

    const grpcClient = new clientRef[name](this.url, credentials, options);
    this.clients.set(name, grpcClient);
    return grpcClient;
  }

  public getKeepaliveOptions() {
    if (!isObject(this.options.keepalive)) {
      return {};
    }
    const keepaliveKeys: Record<
      keyof NonNullable<GrpcOptions['options']['keepalive']>,
      string
    > = {
      keepaliveTimeMs: 'grpc.keepalive_time_ms',
      keepaliveTimeoutMs: 'grpc.keepalive_timeout_ms',
      keepalivePermitWithoutCalls: 'grpc.keepalive_permit_without_calls',
      http2MaxPingsWithoutData: 'grpc.http2.max_pings_without_data',
      http2MinTimeBetweenPingsMs: 'grpc.http2.min_time_between_pings_ms',
      http2MinPingIntervalWithoutDataMs:
        'grpc.http2.min_ping_interval_without_data_ms',
      http2MaxPingStrikes: 'grpc.http2.max_ping_strikes',
    };

    const keepaliveOptions = {};
    for (const [optionKey, optionValue] of Object.entries(
      this.options.keepalive,
    )) {
      const key = keepaliveKeys[optionKey];
      if (key === undefined) {
        continue;
      }
      keepaliveOptions[key] = optionValue;
    }
    return keepaliveOptions;
  }

  public createServiceMethod(
    client: any,
    methodName: string,
  ): (...args: unknown[]) => Observable<unknown> {
    return client[methodName].responseStream
      ? this.createStreamServiceMethod(client, methodName)
      : this.createUnaryServiceMethod(client, methodName);
  }

  public createStreamServiceMethod(
    client: unknown,
    methodName: string,
  ): (...args: any[]) => Observable<any> {
    return (...args: any[]) => {
      const isRequestStream = client![methodName].requestStream;
      const stream = new Observable(observer => {
        let isClientCanceled = false;
        let upstreamSubscription: Subscription | null = null;

        const callArgs = this.applyDispatchHook(client, methodName, args);
        const upstreamSubjectOrData = callArgs[0];

        const isUpstreamSubject =
          upstreamSubjectOrData && isFunction(upstreamSubjectOrData.subscribe);

        const call =
          isRequestStream && isUpstreamSubject
            ? client![methodName](...getArgumentsAfterRequest(callArgs))
            : client![methodName](
                ...callArgs.slice(0, 1),
                ...getArgumentsAfterRequest(callArgs),
              );

        if (isRequestStream && isUpstreamSubject) {
          upstreamSubscription = this.writeRequestStream(
            call,
            upstreamSubjectOrData,
            observer,
          );
        }
        call.on('data', (data: any) => observer.next(data));
        call.on('error', (error: any) => {
          if (error.details === GRPC_CANCELLED) {
            call.destroy();
            if (isClientCanceled) {
              return;
            }
          }
          observer.error(this.serializeError(error));
        });
        call.on('end', () => {
          if (upstreamSubscription) {
            upstreamSubscription.unsubscribe();
            upstreamSubscription = null;
          }
          call.removeAllListeners();
          observer.complete();
        });
        return () => {
          if (upstreamSubscription) {
            upstreamSubscription.unsubscribe();
            upstreamSubscription = null;
          }

          if (call.finished) {
            return undefined;
          }
          isClientCanceled = true;
          call.cancel();
        };
      });
      return observeInSubscriberContext(stream);
    };
  }

  public createUnaryServiceMethod(
    client: any,
    methodName: string,
  ): (...args: any[]) => Observable<any> {
    return (...args: any[]) => {
      const isRequestStream = client[methodName].requestStream;
      const upstreamSubjectOrData = args[0];
      const isUpstreamSubject =
        upstreamSubjectOrData && isFunction(upstreamSubjectOrData.subscribe);

      if (isRequestStream && isUpstreamSubject) {
        return new Observable(observer => {
          let isClientCanceled = false;
          const callArgs = [
            (error: any, data: unknown) => {
              if (error) {
                if (error.details === GRPC_CANCELLED || error.code === 1) {
                  call.destroy();
                  if (isClientCanceled) {
                    return;
                  }
                }
                return observer.error(this.serializeError(error));
              }
              observer.next(data);
              observer.complete();
            },
          ];
          callArgs.unshift(
            ...getArgumentsAfterRequest(
              this.applyDispatchHook(client, methodName, args),
            ),
          );
          const call = client[methodName](...callArgs);

          const upstreamSubscription: Subscription = this.writeRequestStream(
            call,
            upstreamSubjectOrData,
            observer,
          );

          return () => {
            upstreamSubscription.unsubscribe();
            if (!call.finished) {
              isClientCanceled = true;
              call.cancel();
            }
          };
        }).pipe(observeInSubscriberContext);
      }
      return new Observable(observer => {
        const callArgs = this.applyDispatchHook(client, methodName, args);
        const call = client[methodName](
          ...callArgs.slice(0, 1),
          ...getArgumentsAfterRequest(callArgs),
          (error: any, data: any) => {
            if (error) {
              return observer.error(this.serializeError(error));
            }
            observer.next(data);
            observer.complete();
          },
        );

        return () => {
          if (!call.finished) {
            call.cancel();
          }
        };
      }).pipe(observeInSubscriberContext);
    };
  }

  /**
   * Writes the values of a request stream to the call, and ends the call once
   * the stream completes.
   *
   * The call is an object mode stream, whose "write" throws on null where
   * nothing catches it, so null fails the call instead, as a null response
   * does on the server. What a request stream emits synchronously after the
   * null, while it cannot be unsubscribed from yet, is not sent either, so
   * the server cannot take the rest of the stream for all of it.
   */
  protected writeRequestStream(
    call: any,
    upstream: any,
    observer: Subscriber<unknown>,
  ): Subscription {
    let pending: Promise<void> | undefined;
    let isFailed = false;
    const fail = (err: unknown) => {
      if (!observer.closed) {
        observer.error(this.serializeError(err));
      }
    };
    const write = (value: unknown) => {
      if (isFailed) {
        return;
      }
      if (value === null) {
        isFailed = true;
        return fail(this.createNullRequestError());
      }
      call.write(value);
    };
    const end = () => {
      if (!isFailed && !observer.closed) {
        call.end();
      }
    };
    return upstream.subscribe(
      (value: unknown) => {
        if (!pending && !(value instanceof Promise)) {
          return write(value);
        }
        // An async map can reject while an earlier write is pending.
        // Observe both immediately, but only write in emission order.
        pending = Promise.all([pending, value])
          .then(([, request]) => {
            if (!observer.closed) {
              write(request);
            }
          })
          .catch(fail);
      },
      fail,
      () => {
        if (pending) {
          void pending.then(end).catch(fail);
        } else {
          end();
        }
      },
    );
  }

  private createNullRequestError() {
    const details = 'The request stream emitted a null value';
    return Object.assign(new Error(details), {
      code: GrpcStatus.INTERNAL,
      details,
    });
  }

  /**
   * Runs the dispatch hook for a call - gRPC calls do not go through `send()`
   * or `emit()` - once per subscription, in the subscriber's context.
   *
   * Returns the arguments to make the call with: the caller's, with the
   * metadata the hook attached added to the call's `Metadata` under every key
   * the caller did not set. A `Metadata` the caller passed is cloned rather
   * than changed, as it may be reused for other calls.
   */
  protected applyDispatchHook(
    client: any,
    methodName: string,
    args: any[],
  ): any[] {
    if (!this.onDispatchHook) {
      return args;
    }
    // A gRPC method is known by its path, e.g. "/hero.HeroesService/FindOne"
    const pattern = client[methodName]?.path ?? methodName;
    const packet = this.createPacket(pattern, args[0]);
    if (!hasPacketMetadata(packet.metadata)) {
      return args;
    }
    const [data, maybeMetadata, ...rest] = args;
    const isMetadata = maybeMetadata instanceof grpcPackage.Metadata;
    const metadata = isMetadata
      ? maybeMetadata.clone()
      : new grpcPackage.Metadata();
    for (const [key, value] of Object.entries(packet.metadata)) {
      assertSendableMetadataEntry(key, value);
      if (metadata.get(key).length === 0) {
        metadata.set(key, value);
      }
    }
    // Call options passed in place of the metadata move one place along
    return isMetadata || isNil(maybeMetadata)
      ? [data, metadata, ...rest]
      : [data, metadata, maybeMetadata, ...rest];
  }

  public createClients(): any[] {
    const grpcContext = this.loadProto();
    const packageOption = this.getOptionsProp(this.options, 'package');
    const grpcPackages: any[] = [];
    const packageNames = Array.isArray(packageOption)
      ? packageOption
      : [packageOption];

    for (const packageName of packageNames) {
      const grpcPkg = this.lookupPackage(grpcContext, packageName);

      if (!grpcPkg) {
        const invalidPackageError = new InvalidGrpcPackageException(
          packageName,
        );
        this.logger.error(
          invalidPackageError.message,
          invalidPackageError.stack,
        );
        throw invalidPackageError;
      }
      grpcPackages.push(grpcPkg);
    }
    return grpcPackages;
  }

  public loadProto(): any {
    try {
      const packageDefinition = getGrpcPackageDefinition(
        this.options,
        grpcProtoLoaderPackage,
      );
      return grpcPackage.loadPackageDefinition(packageDefinition);
    } catch (err) {
      const invalidProtoError = new InvalidProtoDefinitionException(err.path);
      const message =
        err && err.message ? err.message : invalidProtoError.message;

      this.logger.error(message, invalidProtoError.stack);
      throw invalidProtoError;
    }
  }

  public lookupPackage(root: any, packageName: string) {
    /** Reference: https://github.com/kondi/rxjs-grpc */
    let pkg = root;

    if (packageName) {
      for (const name of packageName.split('.')) {
        if (!pkg) {
          break;
        }
        pkg = pkg[name];
      }
    }

    return pkg;
  }

  public close() {
    this.clients.forEach(client => {
      if (client instanceof grpcPackage.Client && client.close?.path) {
        // A service's Close RPC also appears as "close" on the generated client.
        grpcPackage.Client.prototype.close.call(client);
      } else if (client && isFunction(client.close)) {
        client.close();
      }
    });
    this.clients.clear();
    this.grpcClients = [];
  }

  public async connect(): Promise<any> {
    throw new Error('The "connect()" method is not supported in gRPC mode.');
  }

  public send<TResult = any, TInput = any>(
    pattern: any,
    data: TInput,
  ): Observable<TResult> {
    throw new Error(
      'Method is not supported in gRPC mode. Use ClientGrpc instead (learn more in the documentation).',
    );
  }

  protected getClient(name: string): any {
    return this.grpcClients.find(client => Object.hasOwn(client, name));
  }

  protected publish(packet: any, callback: (packet: any) => any): any {
    throw new Error(
      'Method is not supported in gRPC mode. Use ClientGrpc instead (learn more in the documentation).',
    );
  }

  protected async dispatchEvent(packet: any): Promise<any> {
    throw new Error(
      'Method is not supported in gRPC mode. Use ClientGrpc instead (learn more in the documentation).',
    );
  }

  public on<EventKey extends never = never, EventCallback = any>(
    event: EventKey,
    callback: EventCallback,
  ) {
    throw new Error('Method is not supported in gRPC mode.');
  }

  public unwrap<T>(): T {
    throw new Error('Method is not supported in gRPC mode.');
  }
}
