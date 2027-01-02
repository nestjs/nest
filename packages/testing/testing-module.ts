import {
  ConsoleLogger,
  type HttpServer,
  type INestApplication,
  type INestMicroservice,
  Logger,
  type NestApplicationOptions,
  type Type,
} from '@nestjs/common';
import {
  type AbstractHttpAdapter,
  NestApplication,
  NestApplicationContext,
} from '@nestjs/core';
import {
  type NestMicroserviceOptions,
  type NestApplicationContextOptions,
  tryLoadPackage,
  loadPackageSync,
  isFunction,
  isNil,
} from '@nestjs/common/internal';
import type {
  ApplicationConfig,
  NestContainer,
  GraphInspector,
} from '@nestjs/core';
import type { Module } from '@nestjs/core/internal';
import {
  canRequireImportedModules,
  requirePackage,
} from './utils/require-package.util.js';

type ApplicationFromAdapter<TAdapter extends AbstractHttpAdapter> =
  TAdapter extends AbstractHttpAdapter<any, any, any, infer TApplication>
    ? TApplication
    : INestApplication;

/**
 * @publicApi
 */
export class TestingModule extends NestApplicationContext {
  protected readonly graphInspector: GraphInspector;

  constructor(
    container: NestContainer,
    graphInspector: GraphInspector,
    contextModule: Module,
    private readonly applicationConfig: ApplicationConfig,
    scope: Type<any>[] = [],
  ) {
    const options = {};
    super(container, options, contextModule, scope);

    this.graphInspector = graphInspector;
  }

  /**
   * Pre-load optional packages so that createNestApplication,
   * createNestMicroservice and createHttpAdapter can stay synchronous.
   * Called from TestingModuleBuilder.compile().
   *
   * Only where these methods cannot load the packages themselves: most unit
   * tests never call them, and loading Express and the microservices takes far
   * longer than the rest of compile(), in every test file.
   */
  private async preloadLazyPackages(): Promise<void> {
    if (canRequireImportedModules()) {
      return;
    }
    await tryLoadPackage(
      '@nestjs/platform-express',
      () => import('@nestjs/platform-express'),
    );
    await tryLoadPackage(
      '@nestjs/microservices',
      () => import('@nestjs/microservices'),
    );
  }

  private isHttpServer(
    serverOrOptions:
      HttpServer | AbstractHttpAdapter | NestApplicationOptions | undefined,
  ): serverOrOptions is HttpServer | AbstractHttpAdapter {
    return !!(serverOrOptions && (serverOrOptions as HttpServer).patch);
  }

  /**
   * Creates a Nest application and infers its type from the supplied adapter.
   * A contextual application type takes precedence when supplied.
   * Adapters typed as `AbstractHttpAdapter`, `HttpServer`, or `any` use the
   * fallback overloads.
   */
  public createNestApplication<
    TAdapter extends AbstractHttpAdapter,
    T extends INestApplication = ApplicationFromAdapter<TAdapter>,
  >(
    httpAdapter: TAdapter &
      (AbstractHttpAdapter extends TAdapter ? never : unknown),
    options?: NestApplicationOptions,
  ): T;
  /**
   * Preserves the original adapter signature, including an explicit `never`
   * application type and `HttpServer` / `AbstractHttpAdapter` / `any` adapters.
   */
  public createNestApplication<T extends INestApplication = INestApplication>(
    httpAdapter: HttpServer | AbstractHttpAdapter,
    options?: NestApplicationOptions,
  ): T;
  /**
   * Kept last so `Parameters` and `ReturnType` continue to see the
   * options-only signature.
   */
  public createNestApplication<T extends INestApplication = INestApplication>(
    options?: NestApplicationOptions,
  ): T;
  public createNestApplication<T extends INestApplication = INestApplication>(
    serverOrOptions:
      HttpServer | AbstractHttpAdapter | NestApplicationOptions | undefined,
    options?: NestApplicationOptions,
  ): T {
    const [httpAdapter, ownOptions] = this.isHttpServer(serverOrOptions)
      ? [serverOrOptions, options]
      : [this.createHttpAdapter(), serverOrOptions];
    const appOptions = this.withModuleInstrument(ownOptions);

    this.applyLogger(appOptions);
    this.container.setHttpAdapter(httpAdapter);

    const instance = new NestApplication(
      this.container,
      httpAdapter,
      this.applicationConfig,
      this.graphInspector,
      appOptions,
    );
    return this.createAdapterProxy<T>(instance, httpAdapter);
  }

  public createNestMicroservice<T extends object>(
    options: NestMicroserviceOptions & T,
  ): INestMicroservice {
    const { NestMicroservice } = loadPackageSync(
      '@nestjs/microservices',
      'TestingModule',
      () => requirePackage('@nestjs/microservices'),
    );
    this.applyLogger(options);
    return new NestMicroservice(
      this.container,
      this.withModuleInstrument(options),
      this.graphInspector,
      this.applicationConfig,
    );
  }

  /**
   * The `instrument` passed to `Test.createTestingModule()` has already decorated
   * the module's providers; applications and microservices created from the
   * module use it too, unless their own options set one.
   */
  private withModuleInstrument<
    T extends NestApplicationContextOptions | undefined,
  >(options: T): T {
    const instrument = this.container.contextOptions?.instrument;
    if (!instrument || options?.instrument) {
      return options;
    }
    return { ...options, instrument } as T;
  }

  private createHttpAdapter<T = any>(httpServer?: T): AbstractHttpAdapter {
    const { ExpressAdapter } = loadPackageSync(
      '@nestjs/platform-express',
      'TestingModule',
      () => requirePackage('@nestjs/platform-express'),
    );
    return new ExpressAdapter(httpServer);
  }

  private applyLogger(options: NestApplicationContextOptions | undefined) {
    if (!options) {
      return;
    }
    const { logger, forceConsole } = options;
    if (forceConsole && Array.isArray(logger)) {
      // As with NestFactory: the log levels are set on this logger below
      Logger.overrideLogger(new ConsoleLogger({ forceConsole: true }));
    }
    // As with NestFactory: "logger: true" keeps the current (testing) logger
    if ((logger as boolean) !== true && !isNil(logger)) {
      Logger.overrideLogger(logger);
    } else if (forceConsole) {
      Logger.overrideLogger(new ConsoleLogger({ forceConsole: true }));
    }
  }

  private createAdapterProxy<T>(app: NestApplication, adapter: HttpServer): T {
    const proxy = new Proxy(app, {
      get: (receiver: Record<string, any>, prop: string) => {
        if (!(prop in receiver) && prop in adapter) {
          const value = adapter[prop];
          if (!isFunction(value)) {
            return value;
          }
          // Called on the adapter, as on applications created by NestFactory.
          // Chainable methods keep returning the application.
          return (...args: unknown[]) => {
            const result = value.apply(adapter, args);
            return result === adapter ? proxy : result;
          };
        }
        return receiver[prop];
      },
    });
    return proxy as any as T;
  }
}
