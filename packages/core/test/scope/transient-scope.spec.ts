import { forwardRef, Inject, Injectable, Scope, Type } from '@nestjs/common';
import { ContextIdFactory, INQUIRER, ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';

describe('Transient scope', () => {
  const SOME_TOKEN = Symbol('SomeToken');

  @Injectable({ scope: Scope.TRANSIENT })
  class TransientService {
    public context: string;

    constructor(
      @Inject(INQUIRER) private inquirer: any,
      @Inject(SOME_TOKEN) public token: string,
    ) {
      this.context = inquirer.constructor.name;
    }
  }

  @Injectable()
  class RegularService {
    constructor(
      public transient: TransientService,
      @Inject(SOME_TOKEN) public token: string,
    ) {}
  }

  @Injectable()
  class DynamicService {
    constructor(
      public regular: RegularService,
      public transient: TransientService,
    ) {}
  }

  describe('creating an instance with moduleRef.create', () => {
    let service: DynamicService;
    let moduleRef: ModuleRef;

    beforeEach(async () => {
      const module = await Test.createTestingModule({
        providers: [
          RegularService,
          TransientService,
          DynamicService,
          { provide: SOME_TOKEN, useValue: 'some-value' },
        ],
      }).compile();

      moduleRef = module.get(ModuleRef);
      service = await moduleRef.create(DynamicService);
    });

    it('should be able to inject a regular dependency', async () => {
      expect(service.regular.token).toBe('some-value');
      expect(service.regular.transient.context).toBe(RegularService.name);
    });

    it('should be able to inject a transient-scoped dependency', async () => {
      expect(service.transient.token).toBe('some-value');
      expect(service.transient.context).toBe(DynamicService.name);
    });

    it('should work correctly when there is another class that injects the same dependency', async () => {
      @Injectable()
      class AnotherDynamicService {
        constructor(
          public regular: RegularService,
          public transient: TransientService,
        ) {}
      }

      const service2 = await moduleRef.create(AnotherDynamicService);

      expect(service2.regular.token).toBe('some-value');
      expect(service2.regular.transient.context).toBe(RegularService.name);

      expect(service2.transient.token).toBe('some-value');
      expect(service2.transient.context).toBe(AnotherDynamicService.name);
    });
  });

  describe('when a transient provider injects another one that injects INQUIRER', () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class TransientLogger {
      @Inject(INQUIRER)
      public readonly propertyInquirer: object;

      constructor(@Inject(INQUIRER) public readonly inquirer: object) {}
    }

    @Injectable({ scope: Scope.TRANSIENT })
    class Repository {
      @Inject()
      public readonly propertyLogger: TransientLogger;

      constructor(public readonly logger: TransientLogger) {}
    }

    @Injectable({ scope: Scope.TRANSIENT })
    class RepositoryCache {
      constructor(
        public readonly repository: Repository,
        public readonly logger: TransientLogger,
        @Inject('FACTORY') public readonly factory: TransientLogger,
      ) {}
    }

    @Injectable()
    class StaticConsumer {
      constructor(
        public readonly logger: TransientLogger,
        public readonly cache: RepositoryCache,
        @Inject('FACTORY') public readonly factory: TransientLogger,
      ) {}
    }

    @Injectable({ scope: Scope.REQUEST })
    class RequestConsumer extends StaticConsumer {}

    const compile = () =>
      Test.createTestingModule({
        providers: [
          TransientLogger,
          Repository,
          RepositoryCache,
          StaticConsumer,
          RequestConsumer,
          {
            provide: 'FACTORY',
            scope: Scope.TRANSIENT,
            inject: [TransientLogger],
            useFactory: (logger: TransientLogger) => logger,
          },
        ],
      }).compile();

    const expectInquirer = (logger: TransientLogger, type: Type<unknown>) => {
      expect(logger.inquirer.constructor).toBe(type);
      expect(logger.propertyInquirer.constructor).toBe(type);
    };

    const expectDirectConsumers = (cache: RepositoryCache) => {
      expectInquirer(cache.logger, RepositoryCache);
      expectInquirer(cache.repository.logger, Repository);
      expectInquirer(cache.repository.propertyLogger, Repository);
      // A factory has no class, so its consumer stands for it
      expectInquirer(cache.factory, RepositoryCache);
    };

    it('should inject the direct consumer in a static provider', async () => {
      const module = await compile();
      const consumer = module.get(StaticConsumer);

      expectInquirer(consumer.logger, StaticConsumer);
      expectInquirer(consumer.factory, StaticConsumer);
      expectDirectConsumers(consumer.cache);
    });

    it('should inject the direct consumer in a request-scoped provider', async () => {
      const module = await compile();

      // The next contexts reuse the metadata that the first one collects
      for (let i = 0; i < 2; i++) {
        const consumer = await module.resolve(RequestConsumer);

        expectInquirer(consumer.logger, RequestConsumer);
        expectInquirer(consumer.factory, RequestConsumer);
        expectDirectConsumers(consumer.cache);
      }
    });

    it('should inject the direct consumer in a transient provider resolved on its own', async () => {
      const module = await compile();

      expectDirectConsumers(await module.resolve(RepositoryCache));
    });
  });

  describe('when a request-scoped factory injects a provider that injects INQUIRER', () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class TransientLogger {
      constructor(@Inject(INQUIRER) public readonly inquirer: object) {}
    }

    @Injectable()
    class UsersService {
      constructor(@Inject('DB') public readonly logger: TransientLogger) {}
    }

    @Injectable()
    class OrdersService {
      constructor(@Inject('DB') public readonly logger: TransientLogger) {}
    }

    it('should not inject the consumer that was resolved first', async () => {
      const module = await Test.createTestingModule({
        providers: [
          TransientLogger,
          UsersService,
          OrdersService,
          {
            provide: 'DB',
            scope: Scope.REQUEST,
            inject: [TransientLogger],
            useFactory: (logger: TransientLogger) => logger,
          },
        ],
      }).compile();
      const contextId = ContextIdFactory.create();

      await module.resolve(UsersService, contextId);
      const { logger } = await module.resolve(OrdersService, contextId);

      expect(logger.inquirer).toBeUndefined();
    });
  });

  describe('when two transient providers depend on each other', () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class LogShipper {
      constructor(
        @Inject(forwardRef(() => AppLogger)) public readonly logger: unknown,
      ) {}
    }

    @Injectable({ scope: Scope.TRANSIENT })
    class AppLogger {
      constructor(public readonly shipper: LogShipper) {}
    }

    @Injectable()
    class UsersService {
      constructor(public readonly logger: AppLogger) {}
    }

    @Injectable({ scope: Scope.REQUEST })
    class RequestScopedUsersService {
      constructor(public readonly logger: AppLogger) {}
    }

    it('should throw while a static consumer of them is created', async () => {
      const builder = Test.createTestingModule({
        providers: [UsersService, AppLogger, LogShipper],
      });

      await expect(builder.compile()).rejects.toThrow(
        'A circular dependency has been detected inside "AppLogger"',
      );
    });

    it('should throw when a request-scoped consumer of them is resolved', async () => {
      const module = await Test.createTestingModule({
        providers: [RequestScopedUsersService, AppLogger, LogShipper],
      }).compile();

      await expect(
        module.resolve(RequestScopedUsersService, ContextIdFactory.create()),
      ).rejects.toThrow(
        'A circular dependency has been detected inside "AppLogger"',
      );
    });

    it('should throw when the cycle goes through a third one', async () => {
      const builder = Test.createTestingModule({
        providers: [
          { provide: 'consumer', useFactory: () => ({}), inject: ['first'] },
          ...[
            ['first', 'second'],
            ['second', 'third'],
            ['third', 'first'],
          ].map(([provide, dependency]) => ({
            provide,
            useFactory: () => ({}),
            inject: [dependency],
            scope: Scope.TRANSIENT,
          })),
        ],
      });

      await expect(builder.compile()).rejects.toThrow(
        'A circular dependency has been detected inside "first"',
      );
    });
  });
});
