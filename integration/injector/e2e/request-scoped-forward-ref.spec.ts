import {
  CanActivate,
  Controller,
  forwardRef,
  Get,
  Inject,
  INestApplication,
  Injectable,
  Optional,
  Provider,
  Scope,
  Type,
  UnauthorizedException,
} from '@nestjs/common';
import {
  APP_GUARD,
  ContextId,
  ContextIdFactory,
  ContextIdStrategy,
  HostComponentInfo,
  ModuleRef,
  REQUEST,
} from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test, TestingModule } from '@nestjs/testing';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsException,
} from '@nestjs/websockets';
import request from 'supertest';
import WebSocket from 'ws';
import { CircularDependencyException } from '../../../packages/core/errors/exceptions/circular-dependency.exception.js';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

type Request = { headers: Record<string, string | undefined> };

const assertAuthorized = (request: Request) => {
  if (request.headers['x-api-key'] !== 'secret') {
    throw new UnauthorizedException();
  }
};

const authorized: Request = { headers: { 'x-api-key': 'secret' } };
const anonymous: Request = { headers: {} };

describe('Request-scoped providers with a forward reference', () => {
  describe('when there is no circular dependency', () => {
    @Injectable()
    class AuditLog {}

    // Request-scoped only because it injects REQUEST
    @Injectable()
    class TenantContext {
      public readonly tenant: string;

      constructor(
        @Inject(REQUEST) request: Request,
        @Inject(forwardRef(() => AuditLog)) public readonly log: AuditLog,
      ) {
        assertAuthorized(request);
        this.tenant = 'acme';
      }
    }

    @Controller('invoices')
    class InvoicesController {
      constructor(private readonly tenantContext: TenantContext) {}

      @Get()
      list() {
        return { tenant: `${this.tenantContext.tenant}` };
      }
    }

    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [InvoicesController],
        providers: [AuditLog, TenantContext],
      }).compile();
      app = await listenOnLoopback(
        moduleRef.createNestApplication({ logger: false }),
      );
    });

    afterAll(async () => {
      await app.close();
    });

    it('should not run the handler when its constructor throws', async () => {
      await request(app.getHttpServer()).get('/invoices').expect(401);
    });

    it('should run the handler with the constructed provider', async () => {
      await request(app.getHttpServer())
        .get('/invoices')
        .set('x-api-key', 'secret')
        .expect(200, { tenant: 'acme' });
    });
  });

  describe.each([
    ['one side', false],
    ['both sides', true],
  ])('when %s of a circular dependency use "forwardRef()"', (_, bothSides) => {
    @Injectable()
    class TenantContext {
      public readonly isConstructed = true;

      constructor(
        @Inject(REQUEST) request: Request,
        @Inject(forwardRef(() => TenantService))
        public readonly service: { tenant: TenantContext },
      ) {
        assertAuthorized(request);
      }
    }

    @Injectable()
    class TenantService {
      constructor(
        @Inject(bothSides ? forwardRef(() => TenantContext) : TenantContext)
        public readonly tenant: TenantContext,
      ) {}
    }

    @Injectable()
    class Consumer {
      constructor(public readonly service: TenantService) {}
    }

    let moduleRef: TestingModule;

    beforeAll(async () => {
      moduleRef = await Test.createTestingModule({
        providers: [TenantContext, TenantService, Consumer],
      }).compile();
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    const resolve = <T>(type: Type<T>, request: Request) => {
      const contextId = ContextIdFactory.create();
      moduleRef.registerRequestByContextId(request, contextId);
      return moduleRef.resolve(type, contextId);
    };

    it('should reject when its constructor throws', async () => {
      await expect(resolve(Consumer, anonymous)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('should keep rejecting for the same context', async () => {
      const contextId = ContextIdFactory.create();
      moduleRef.registerRequestByContextId(anonymous, contextId);

      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(
          moduleRef.resolve(Consumer, contextId),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }
    });

    it('should reject "ModuleRef#create()" when its constructor throws', async () => {
      const contextId = ContextIdFactory.create();
      moduleRef.registerRequestByContextId(anonymous, contextId);

      await expect(
        moduleRef.get(ModuleRef).create(Consumer, contextId),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('should construct both sides', async () => {
      const { service } = await resolve(Consumer, authorized);

      expect(service.tenant.isConstructed).toBe(true);
      expect(service.tenant.service).toBe(service);
    });
  });

  describe('when resolving circular providers directly', () => {
    function withTimeout<T>(promise: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout>;

      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error('Provider resolution did not settle within 2000ms'),
            ),
          2000,
        );
      });

      return Promise.race([promise, timeout]).finally(() =>
        clearTimeout(timer),
      );
    }

    const CONNECTION = 'CONNECTION';

    async function createFixture(bothSides: boolean, connection?: Provider) {
      @Injectable({ scope: Scope.REQUEST })
      class UpdateUsecase {
        constructor(
          @Inject(forwardRef(() => CreateUsecase))
          public readonly create: { update: UpdateUsecase },
          @Optional() @Inject(CONNECTION) public readonly connection?: string,
        ) {}
      }

      @Injectable({ scope: Scope.REQUEST })
      class CreateUsecase {
        constructor(
          @Inject(bothSides ? forwardRef(() => UpdateUsecase) : UpdateUsecase)
          public readonly update: UpdateUsecase,
          @Optional() @Inject(CONNECTION) public readonly connection?: string,
        ) {}
      }

      const moduleRef = await Test.createTestingModule({
        providers: [
          UpdateUsecase,
          CreateUsecase,
          ...(connection ? [connection] : []),
        ],
      }).compile();

      return { moduleRef, CreateUsecase, UpdateUsecase };
    }

    describe.each(['create-first', 'update-first'] as const)(
      'Request-scoped circular dependencies (%s)',
      order => {
        it('rejects the unsupported one-sided cycle without hanging', async () => {
          const { moduleRef, CreateUsecase, UpdateUsecase } =
            await createFixture(false);

          try {
            if (order === 'update-first') {
              const first = await withTimeout(
                moduleRef.resolve<UpdateUsecase>(
                  UpdateUsecase,
                  ContextIdFactory.create(),
                ),
              );
              expect(first).toBeInstanceOf(UpdateUsecase);
            }

            // Unlike the consumer case above, resolve the plain side directly rather than entering through the forwardRef() side.
            await expect(
              withTimeout(
                moduleRef.resolve<CreateUsecase>(
                  CreateUsecase,
                  ContextIdFactory.create(),
                ),
              ),
            ).rejects.toBeInstanceOf(CircularDependencyException);
          } finally {
            await moduleRef.close();
          }
        });

        it('constructs both providers with two-sided forward references', async () => {
          const { moduleRef, CreateUsecase, UpdateUsecase } =
            await createFixture(true);

          try {
            const types =
              order === 'create-first'
                ? [CreateUsecase, UpdateUsecase]
                : [UpdateUsecase, CreateUsecase];

            for (const type of types) {
              const contextId = ContextIdFactory.create();
              const instance = await withTimeout(
                moduleRef.resolve<object>(type, contextId),
              );

              if (instance instanceof CreateUsecase) {
                expect(instance.update).toBeInstanceOf(UpdateUsecase);
                expect(instance.update.create).toBe(instance);
              } else {
                expect(instance).toBeInstanceOf(UpdateUsecase);
                const update = instance as UpdateUsecase;
                expect(update.create).toBeInstanceOf(CreateUsecase);
                expect(update.create.update).toBe(update);
              }
            }
          } finally {
            await moduleRef.close();
          }
        });
      },
    );

    describe('when several requests resolve them at once', () => {
      // Keeps the load of each request running while the others come in
      const connection: Provider = {
        provide: CONNECTION,
        scope: Scope.REQUEST,
        inject: [REQUEST],
        useFactory: async (request: Request) => {
          await new Promise(resolve => setTimeout(resolve, 5));
          assertAuthorized(request);
          return 'connected';
        },
      };

      const resolveEach = (
        moduleRef: TestingModule,
        types: Type<object>[],
        requests: Request[],
      ) =>
        requests.map((request, index) => {
          const contextId = ContextIdFactory.create();
          moduleRef.registerRequestByContextId(request, contextId);
          return moduleRef.resolve(types[index % types.length], contextId);
        });

      it('constructs both providers with two-sided forward references for every request', async () => {
        const { moduleRef, CreateUsecase, UpdateUsecase } = await createFixture(
          true,
          connection,
        );

        try {
          const instances = await withTimeout(
            Promise.all(
              resolveEach(
                moduleRef,
                [CreateUsecase, UpdateUsecase],
                Array.from({ length: 20 }, () => authorized),
              ),
            ),
          );

          for (const instance of instances) {
            const create =
              instance instanceof CreateUsecase
                ? instance
                : (instance as InstanceType<typeof UpdateUsecase>).create;
            expect(create.update.create).toBe(create);
          }
        } finally {
          await moduleRef.close();
        }
      });

      it('rejects only the requests whose dependency fails', async () => {
        const { moduleRef, CreateUsecase, UpdateUsecase } = await createFixture(
          true,
          connection,
        );
        const requests = Array.from({ length: 20 }, (_, index) =>
          index % 5 ? authorized : anonymous,
        );

        try {
          const results = await withTimeout(
            Promise.allSettled(
              resolveEach(moduleRef, [CreateUsecase, UpdateUsecase], requests),
            ),
          );

          expect(results.map(result => result.status)).toEqual(
            requests.map(request =>
              request === authorized ? 'fulfilled' : 'rejected',
            ),
          );
        } finally {
          await moduleRef.close();
        }
      });

      it('rejects the unsupported one-sided cycle for every request without hanging', async () => {
        const { moduleRef, CreateUsecase } = await createFixture(
          false,
          connection,
        );

        try {
          const results = await withTimeout(
            Promise.allSettled(
              resolveEach(
                moduleRef,
                [CreateUsecase],
                Array.from({ length: 10 }, () => authorized),
              ),
            ),
          );

          for (const result of results) {
            expect(result).toEqual({
              status: 'rejected',
              reason: expect.any(CircularDependencyException),
            });
          }
        } finally {
          await moduleRef.close();
        }
      });

      it.each([
        ['without', undefined],
        ['with', connection],
      ])(
        'rejects only the plain side of the one-sided cycle when both sides are resolved at once (%s an async dependency)',
        async (_, dependency) => {
          const { moduleRef, CreateUsecase, UpdateUsecase } =
            await createFixture(false, dependency);

          try {
            const results = await withTimeout(
              Promise.allSettled(
                resolveEach(
                  moduleRef,
                  [CreateUsecase, UpdateUsecase],
                  Array.from({ length: 10 }, () => authorized),
                ),
              ),
            );

            results.forEach((result, index) => {
              if (index % 2) {
                expect(result.status).toBe('fulfilled');
              } else {
                expect(result).toEqual({
                  status: 'rejected',
                  reason: expect.any(CircularDependencyException),
                });
              }
            });
          } finally {
            await moduleRef.close();
          }
        },
      );
    });
  });

  describe.each([
    ['class', false],
    ['async factory', true],
  ])('when it depends on a durable %s provider', (_, isAsync) => {
    const knownTenants = ['acme'];
    const tenantSubTrees = new Map<string, ContextId>();

    class TenantContextIdStrategy implements ContextIdStrategy<Request> {
      attach(contextId: ContextId, request: Request) {
        const tenantId = request.headers['x-tenant-id']!;
        if (!tenantSubTrees.has(tenantId)) {
          tenantSubTrees.set(tenantId, ContextIdFactory.create());
        }
        const tenantSubTree = tenantSubTrees.get(tenantId)!;
        return (info: HostComponentInfo) =>
          info.isTreeDurable ? tenantSubTree : contextId;
      }
    }

    @Injectable({ scope: Scope.REQUEST, durable: true })
    class TenantDatabase {
      constructor(@Inject(REQUEST) public readonly request: Request) {}
    }

    // Keeps the load of TenantContext running while other requests come in
    const asyncTenantDatabase: Provider = {
      provide: TenantDatabase,
      scope: Scope.REQUEST,
      durable: true,
      inject: [REQUEST],
      useFactory: async (request: Request) => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return new TenantDatabase(request);
      },
    };

    @Injectable()
    class AuditLog {}

    // Durable, as it depends on TenantDatabase
    @Injectable()
    class TenantContext {
      public readonly tenantId: string;

      constructor(
        database: TenantDatabase,
        @Inject(forwardRef(() => AuditLog)) public readonly log: AuditLog,
      ) {
        const tenantId = database.request.headers['x-tenant-id']!;
        if (!knownTenants.includes(tenantId)) {
          throw new UnauthorizedException();
        }
        this.tenantId = tenantId;
      }
    }

    @Injectable()
    class Consumer {
      constructor(public readonly context: TenantContext) {}
    }

    // Not durable, as it injects REQUEST
    @Injectable()
    class RequestConsumer {
      constructor(
        @Inject(REQUEST) public readonly request: Request,
        public readonly consumer: Consumer,
      ) {}
    }

    let moduleRef: TestingModule;

    beforeAll(async () => {
      moduleRef = await Test.createTestingModule({
        providers: [
          isAsync ? asyncTenantDatabase : TenantDatabase,
          AuditLog,
          TenantContext,
          Consumer,
          RequestConsumer,
        ],
      }).compile();
      ContextIdFactory.apply(new TenantContextIdStrategy());
    });

    afterAll(async () => {
      ContextIdFactory.apply({ attach: () => undefined });
      await moduleRef.close();
    });

    const resolve = <T>(type: Type<T>, tenantId: string) => {
      const request: Request = { headers: { 'x-tenant-id': tenantId } };
      const contextId = ContextIdFactory.getByRequest(request);
      moduleRef.registerRequestByContextId(request, contextId);
      return moduleRef.resolve(type, contextId);
    };

    it('should reject every request of the tenant when its constructor throws', async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(resolve(Consumer, 'initech')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
    });

    it('should reject every request of the tenant for a consumer that is not durable', async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(
          resolve(RequestConsumer, 'umbrella'),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }
    });

    it('should reject the overlapping requests of the tenant when its constructor throws', async () => {
      const results = await Promise.allSettled(
        [Consumer, Consumer, RequestConsumer].map(type =>
          resolve<object>(type, 'hooli'),
        ),
      );

      for (const result of results) {
        expect(result).toEqual({
          status: 'rejected',
          reason: expect.any(UnauthorizedException),
        });
      }
    });

    it('should construct it for the next request of the tenant once its constructor succeeds', async () => {
      await expect(resolve(Consumer, 'globex')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      knownTenants.push('globex');
      const { context } = await resolve(Consumer, 'globex');
      expect(context.tenantId).toBe('globex');
    });

    it('should construct it before the overlapping requests of the tenant use it', async () => {
      const tenantIds = await Promise.all(
        [Consumer, Consumer, RequestConsumer].map(async type => {
          const instance = await resolve<object>(type, 'acme');
          const consumer =
            instance instanceof RequestConsumer ? instance.consumer : instance;
          return (consumer as Consumer).context.tenantId;
        }),
      );

      expect(tenantIds).toEqual(['acme', 'acme', 'acme']);
    });

    it('should share it between the requests of the tenant', async () => {
      const first = await resolve(Consumer, 'acme');
      const second = await resolve(Consumer, 'acme');

      expect(second).toBe(first);
      expect(second.context.tenantId).toBe('acme');
    });

    describe('through the "ModuleRef" of a module', () => {
      // has an injector of its own
      const resolveThroughModule = <T>(type: Type<T>, tenantId: string) => {
        const request: Request = { headers: { 'x-tenant-id': tenantId } };
        const contextId = ContextIdFactory.getByRequest(request);
        moduleRef.registerRequestByContextId(request, contextId);
        return moduleRef.get(ModuleRef).resolve(type, contextId);
      };

      it('should reject every request of the tenant once its constructor threw for another injector', async () => {
        await expect(resolve(Consumer, 'cyberdyne')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        for (let attempt = 0; attempt < 2; attempt++) {
          await expect(
            resolveThroughModule(Consumer, 'cyberdyne'),
          ).rejects.toBeInstanceOf(UnauthorizedException);
        }
        await expect(resolve(Consumer, 'cyberdyne')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      });

      it('should make another injector reject every request of the tenant once its constructor threw', async () => {
        await expect(
          resolveThroughModule(Consumer, 'tyrell'),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        for (let attempt = 0; attempt < 2; attempt++) {
          await expect(resolve(Consumer, 'tyrell')).rejects.toBeInstanceOf(
            UnauthorizedException,
          );
        }
        await expect(
          resolveThroughModule(Consumer, 'tyrell'),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      });

      it('should construct it for a tenant that it accepts', async () => {
        const { context } = await resolveThroughModule(Consumer, 'acme');
        expect(context.tenantId).toBe('acme');
      });
    });
  });

  describe('when a pair that references each other depends on a durable provider that throws', () => {
    const knownTenants = ['acme'];
    const tenantSubTrees = new Map<string, ContextId>();
    // Constructions of TenantConnection per tenant. It lets a tenant in after
    // this many of them, so that loads that keep building the pair below
    // again fail the test instead of never leaving the microtask queue
    const maxRefusals = 100;
    const constructions = new Map<string, number>();

    class TenantContextIdStrategy implements ContextIdStrategy<Request> {
      attach(contextId: ContextId, request: Request) {
        const tenantId = request.headers['x-tenant-id']!;
        if (!tenantSubTrees.has(tenantId)) {
          tenantSubTrees.set(tenantId, ContextIdFactory.create());
        }
        const tenantSubTree = tenantSubTrees.get(tenantId)!;
        return {
          resolve: (info: HostComponentInfo) =>
            info.isTreeDurable ? tenantSubTree : contextId,
          payload: { tenantId },
        };
      }
    }

    @Injectable({ scope: Scope.REQUEST, durable: true })
    class TenantConnection {
      constructor(@Inject(REQUEST) { tenantId }: { tenantId: string }) {
        const count = (constructions.get(tenantId) ?? 0) + 1;
        constructions.set(tenantId, count);
        if (!knownTenants.includes(tenantId) && count < maxRefusals) {
          throw new UnauthorizedException();
        }
      }
    }

    // A pair whose sides do not wait for each other, and a provider that one
    // side waits for while the other side is loaded for it as well
    @Injectable()
    class UsersService {
      constructor(
        @Inject(forwardRef(() => OrdersService)) public readonly orders: any,
        public readonly connection: TenantConnection,
      ) {}
    }

    @Injectable()
    class ReportsService {
      constructor(public readonly users: UsersService) {}
    }

    @Injectable()
    class OrdersService {
      constructor(
        @Inject(forwardRef(() => UsersService)) public readonly users: any,
        public readonly reports: ReportsService,
      ) {}
    }

    @Controller('orders')
    class OrdersController {
      constructor(public readonly orders: OrdersService) {}

      @Get()
      list() {
        return [];
      }
    }

    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [OrdersController],
        providers: [
          TenantConnection,
          UsersService,
          ReportsService,
          OrdersService,
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      await listenOnLoopback(app);
      ContextIdFactory.apply(new TenantContextIdStrategy());
    });

    afterAll(async () => {
      ContextIdFactory.apply({ attach: () => undefined });
      await app.close();
    });

    const resolve = <T>(type: Type<T>, tenantId: string) => {
      const request: Request = { headers: { 'x-tenant-id': tenantId } };
      const contextId = ContextIdFactory.getByRequest(request);
      // as the router does for a durable tree
      app.registerRequestByContextId(contextId.payload, contextId);
      return app.resolve(type, contextId);
    };
    // Lets the loads that a request left behind run
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));

    it('should construct the pair for a tenant that the provider accepts', async () => {
      const orders = await resolve(OrdersService, 'acme');

      expect(orders.users).toBeInstanceOf(UsersService);
      expect(orders.users.orders).toBe(orders);
      expect(orders.reports.users).toBe(orders.users);
    });

    it('should reject every request of the tenant, and construct the provider once per request', async () => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        await expect(resolve(OrdersService, 'soylent')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        await settle();
        expect(constructions.get('soylent')).toBe(attempt);
      }
    });

    it('should reject the overlapping requests of the tenant, and construct the provider once per request at most', async () => {
      const results = await Promise.allSettled(
        [OrdersService, ReportsService, OrdersService].map(type =>
          resolve<object>(type, 'massive'),
        ),
      );
      await settle();

      for (const result of results) {
        expect(result).toEqual({
          status: 'rejected',
          reason: expect.any(UnauthorizedException),
        });
      }
      expect(constructions.get('massive')).toBeLessThanOrEqual(3);
    });

    it('should answer every request of the tenant over HTTP, and construct the provider once per request', async () => {
      const server = app.getHttpServer();
      for (let attempt = 1; attempt <= 2; attempt++) {
        await request(server)
          .get('/orders')
          .set('x-tenant-id', 'initech')
          .expect(401);
        await settle();
        expect(constructions.get('initech')).toBe(attempt);
      }
      await request(server)
        .get('/orders')
        .set('x-tenant-id', 'acme')
        .expect(200);
    });

    it('should construct the pair for the next request of the tenant once the provider accepts it', async () => {
      await expect(resolve(OrdersService, 'stark')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      knownTenants.push('stark');
      const orders = await resolve(OrdersService, 'stark');
      expect(orders.users).toBeInstanceOf(UsersService);
      expect(orders.users.orders).toBe(orders);
      expect(orders.reports.users).toBe(orders.users);
    });
  });

  describe('when a durable provider that throws references one of its dependents through a property', () => {
    const knownTenants = ['acme'];
    const tenantSubTrees = new Map<string, ContextId>();
    // Constructions of TenantConnection per tenant. It lets a tenant in after
    // this many of them, so that loads that keep building its dependents
    // again fail the test instead of never leaving the microtask queue
    const maxRefusals = 100;
    const constructions = new Map<string, number>();

    class TenantContextIdStrategy implements ContextIdStrategy<Request> {
      attach(contextId: ContextId, request: Request) {
        const tenantId = request.headers['x-tenant-id']!;
        if (!tenantSubTrees.has(tenantId)) {
          tenantSubTrees.set(tenantId, ContextIdFactory.create());
        }
        const tenantSubTree = tenantSubTrees.get(tenantId)!;
        return {
          resolve: (info: HostComponentInfo) =>
            info.isTreeDurable ? tenantSubTree : contextId,
          payload: { tenantId },
        };
      }
    }

    @Injectable({ scope: Scope.REQUEST, durable: true })
    class TenantConnection {
      @Inject(forwardRef(() => AuditService))
      public readonly audit: any;

      constructor(@Inject(REQUEST) { tenantId }: { tenantId: string }) {
        const count = (constructions.get(tenantId) ?? 0) + 1;
        constructions.set(tenantId, count);
        if (!knownTenants.includes(tenantId) && count < maxRefusals) {
          throw new UnauthorizedException();
        }
      }
    }

    @Injectable()
    class UsersService {
      constructor(
        @Inject(forwardRef(() => TenantConnection))
        public readonly connection: any,
      ) {}
    }

    @Injectable()
    class NotificationsService {
      constructor(public readonly connection: TenantConnection) {}
    }

    // Asks for UsersService through a property, after its load has failed
    @Injectable()
    class AuditService {
      @Inject(forwardRef(() => UsersService))
      public readonly users: any;

      constructor(
        @Inject(forwardRef(() => NotificationsService))
        public readonly notifications: any,
      ) {}
    }

    @Controller('users')
    class UsersController {
      constructor(public readonly users: UsersService) {}

      @Get()
      list() {
        return [];
      }
    }

    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [UsersController],
        providers: [
          TenantConnection,
          UsersService,
          NotificationsService,
          AuditService,
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      await listenOnLoopback(app);
      ContextIdFactory.apply(new TenantContextIdStrategy());
    });

    afterAll(async () => {
      ContextIdFactory.apply({ attach: () => undefined });
      await app.close();
    });

    const resolve = <T>(type: Type<T>, tenantId: string) => {
      const request: Request = { headers: { 'x-tenant-id': tenantId } };
      const contextId = ContextIdFactory.getByRequest(request);
      // as the router does for a durable tree
      app.registerRequestByContextId(contextId.payload, contextId);
      return app.resolve(type, contextId);
    };
    // Lets the loads that a request left behind run
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));

    it('should construct its dependents for a tenant that it accepts', async () => {
      const users = await resolve(UsersService, 'acme');

      expect(users.connection).toBeInstanceOf(TenantConnection);
      expect(users.connection.audit.users).toBe(users);
    });

    it('should reject every request of the tenant, and construct the provider once per request', async () => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        await expect(resolve(UsersService, 'soylent')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        await settle();
        expect(constructions.get('soylent')).toBe(attempt);
      }
    });

    it('should answer every request of the tenant over HTTP, and construct the provider once per request', async () => {
      const server = app.getHttpServer();
      for (let attempt = 1; attempt <= 2; attempt++) {
        await request(server)
          .get('/users')
          .set('x-tenant-id', 'initech')
          .expect(401);
        await settle();
        expect(constructions.get('initech')).toBe(attempt);
      }
      await request(server)
        .get('/users')
        .set('x-tenant-id', 'acme')
        .expect(200);
    });

    it('should construct its dependents for the next request of the tenant once it accepts it', async () => {
      await expect(resolve(UsersService, 'stark')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await settle();

      knownTenants.push('stark');
      const users = await resolve(UsersService, 'stark');
      expect(users.connection).toBeInstanceOf(TenantConnection);
      expect(users.connection.audit.users).toBe(users);
      expect(constructions.get('stark')).toBe(2);
    });
  });

  describe('when a durable provider waits for an async provider before its forward-referenced property is loaded', () => {
    const knownTenants = ['acme', 'globex'];
    const tenantSubTrees = new Map<string, ContextId>();

    class TenantContextIdStrategy implements ContextIdStrategy<Request> {
      attach(contextId: ContextId, request: Request) {
        const tenantId = request.headers['x-tenant-id']!;
        if (!tenantSubTrees.has(tenantId)) {
          tenantSubTrees.set(tenantId, ContextIdFactory.create());
        }
        const tenantSubTree = tenantSubTrees.get(tenantId)!;
        return {
          resolve: (info: HostComponentInfo) =>
            info.isTreeDurable ? tenantSubTree : contextId,
          payload: { tenantId },
        };
      }
    }

    const TENANT_DATABASE = Symbol('TENANT_DATABASE');
    const TENANT_LICENSE = Symbol('TENANT_LICENSE');

    // Stands for I/O
    const createTenantProvider = (token: symbol): Provider => ({
      provide: token,
      scope: Scope.REQUEST,
      durable: true,
      inject: [REQUEST],
      useFactory: async ({ tenantId }: { tenantId: string }) => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return { tenantId };
      },
    });

    @Injectable()
    class TenantPolicy {
      public readonly tenantId: string;

      constructor(
        @Inject(TENANT_LICENSE) { tenantId }: { tenantId: string },
        @Inject(forwardRef(() => OrdersService)) public readonly orders: any,
      ) {
        if (!knownTenants.includes(tenantId)) {
          throw new UnauthorizedException();
        }
        this.tenantId = tenantId;
      }
    }

    @Injectable()
    class OrdersService {
      // Properties are resolved after the constructor dependencies, so the
      // load of TenantPolicy is deferred only once TENANT_DATABASE is ready,
      // when the next requests of the tenant have already arrived
      @Inject(forwardRef(() => TenantPolicy))
      public readonly policy: any;

      constructor(@Inject(TENANT_DATABASE) public readonly database: unknown) {}
    }

    @Injectable()
    class Consumer {
      constructor(public readonly orders: OrdersService) {}
    }

    let moduleRef: TestingModule;

    const resolve = <T>(type: Type<T>, tenantId: string) => {
      const request: Request = { headers: { 'x-tenant-id': tenantId } };
      const contextId = ContextIdFactory.getByRequest(request);
      // as the router does for a durable tree
      moduleRef.registerRequestByContextId(contextId.payload, contextId);
      return moduleRef.resolve(type, contextId);
    };

    beforeAll(async () => {
      moduleRef = await Test.createTestingModule({
        providers: [
          createTenantProvider(TENANT_DATABASE),
          createTenantProvider(TENANT_LICENSE),
          TenantPolicy,
          OrdersService,
          Consumer,
        ],
      }).compile();
      ContextIdFactory.apply(new TenantContextIdStrategy());
      // The forward reference of a property is known once it is resolved
      // for the first time; only then is its load deferred
      await resolve(Consumer, 'acme');
    });

    afterAll(async () => {
      ContextIdFactory.apply({ attach: () => undefined });
      await moduleRef.close();
    });

    it('should reject the overlapping requests of the tenant when the constructor of the property throws', async () => {
      const results = await Promise.allSettled(
        [Consumer, Consumer, OrdersService].map(type =>
          resolve<object>(type, 'hooli'),
        ),
      );

      for (const result of results) {
        expect(result).toEqual({
          status: 'rejected',
          reason: expect.any(UnauthorizedException),
        });
      }
    });

    it('should construct the property before the overlapping requests of the tenant use it', async () => {
      const instances = await Promise.all(
        [Consumer, Consumer, OrdersService].map(type =>
          resolve<object>(type, 'globex'),
        ),
      );
      const tenantIds = instances.map(instance => {
        const orders = (
          instance instanceof Consumer ? instance.orders : instance
        ) as OrdersService;
        return orders.policy.tenantId;
      });

      expect(tenantIds).toEqual(['globex', 'globex', 'globex']);
    });

    it('should reject every later request of the tenant', async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(resolve(Consumer, 'hooli')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
    });
  });

  describe('when a durable factory of a pair that references each other resolves its other side through "ModuleRef"', () => {
    const tenantSubTrees = new Map<string, ContextId>();

    class TenantContextIdStrategy implements ContextIdStrategy<Request> {
      attach(contextId: ContextId, request: Request) {
        const tenantId = request.headers['x-tenant-id']!;
        if (!tenantSubTrees.has(tenantId)) {
          tenantSubTrees.set(tenantId, ContextIdFactory.create());
        }
        const tenantSubTree = tenantSubTrees.get(tenantId)!;
        return (info: HostComponentInfo) =>
          info.isTreeDurable ? tenantSubTree : contextId;
      }
    }

    const TENANT_SETTINGS = Symbol('TENANT_SETTINGS');

    @Injectable()
    class BillingService {
      constructor(
        @Inject(forwardRef(() => InvoicesService))
        public readonly invoices: any,
        @Inject(TENANT_SETTINGS) public readonly settings: any,
      ) {}
    }

    @Injectable()
    class InvoicesService {
      constructor(
        @Inject(forwardRef(() => BillingService)) public readonly billing: any,
      ) {}
    }

    const tenantSettings: Provider = {
      provide: TENANT_SETTINGS,
      scope: Scope.REQUEST,
      durable: true,
      inject: [ModuleRef, REQUEST],
      useFactory: async (moduleRef: ModuleRef, request: Request) => ({
        // waits for the side the load of this factory is deferred for
        invoices: await moduleRef.resolve(
          InvoicesService,
          ContextIdFactory.getByRequest(request),
        ),
      }),
    };

    let moduleRef: TestingModule;

    beforeAll(async () => {
      moduleRef = await Test.createTestingModule({
        providers: [tenantSettings, BillingService, InvoicesService],
      }).compile();
      ContextIdFactory.apply(new TenantContextIdStrategy());
    });

    afterAll(async () => {
      ContextIdFactory.apply({ attach: () => undefined });
      await moduleRef.close();
    });

    const resolve = <T>(type: Type<T>, tenantId: string) => {
      const request: Request = { headers: { 'x-tenant-id': tenantId } };
      const contextId = ContextIdFactory.getByRequest(request);
      moduleRef.registerRequestByContextId(request, contextId);
      return Promise.race([
        moduleRef.resolve(type, contextId),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Not resolved in time')), 2000),
        ),
      ]);
    };

    it.each([
      ['BillingService', () => BillingService],
      ['InvoicesService', () => InvoicesService],
    ])('should resolve %s', async (_, getType) => {
      const instance = await resolve<object>(getType(), getType().name);
      const billing =
        instance instanceof InvoicesService ? instance.billing : instance;

      expect(billing).toBeInstanceOf(BillingService);
      expect(billing.invoices).toBeInstanceOf(InvoicesService);
      expect(billing.invoices.billing).toBe(billing);
      expect(billing.settings.invoices).toBe(billing.invoices);
    });
  });

  // A default-scoped gateway loads the scoped global enhancers itself, per
  // connection, after resolving its own context.
  describe('when a scoped global guard of a gateway depends on it', () => {
    @Injectable()
    class AuditLog {}

    @Injectable()
    class ClientContext {
      static isAuthorized = false;

      constructor(
        @Inject(REQUEST) public readonly client: object,
        @Inject(forwardRef(() => AuditLog)) public readonly log: AuditLog,
      ) {
        if (!ClientContext.isAuthorized) {
          throw new WsException('Unauthorized');
        }
      }
    }

    @Injectable({ scope: Scope.REQUEST })
    class ClientGuard implements CanActivate {
      constructor(public readonly context: ClientContext) {}

      canActivate() {
        return true;
      }
    }

    @WebSocketGateway({ path: '/forward-ref' })
    class Gateway {
      @SubscribeMessage('open')
      open() {
        return { event: 'open', data: 'granted' };
      }
    }

    let app: INestApplication;

    afterEach(async () => {
      await app.close();
    });

    const send = async () => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          AuditLog,
          ClientContext,
          Gateway,
          { provide: APP_GUARD, useClass: ClientGuard },
        ],
      }).compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.useWebSocketAdapter(new WsAdapter(app));
      await app.listen(0, '127.0.0.1');

      const client = new WebSocket(
        `${(await app.getUrl()).replace('http', 'ws')}/forward-ref`,
      );
      await new Promise(resolve => client.once('open', resolve));
      const reply = new Promise<string>(resolve =>
        client.once('message', data => resolve(data.toString())),
      );
      client.send(JSON.stringify({ event: 'open', data: {} }));
      try {
        return JSON.parse(await reply);
      } finally {
        client.close();
      }
    };

    it('should not run the handler when its constructor throws', async () => {
      ClientContext.isAuthorized = false;

      const reply = await send();

      expect(reply.event).toBe('exception');
      expect(reply.data.message).toBe('Unauthorized');
    });

    it('should run the handler once it is constructed', async () => {
      ClientContext.isAuthorized = true;

      expect(await send()).toEqual({ event: 'open', data: 'granted' });
    });
  });
});
