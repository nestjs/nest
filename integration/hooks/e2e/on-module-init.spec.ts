import {
  Global,
  Inject,
  Injectable,
  Module,
  MiddlewareConsumer,
  NestMiddleware,
  NestModule,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
@Injectable()
class TestInjectable implements OnModuleInit {
  onModuleInit = vi.fn();
}

describe('OnModuleInit', () => {
  it('should call onModuleInit when application starts', async () => {
    const module = await Test.createTestingModule({
      providers: [TestInjectable],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    const instance = module.get(TestInjectable);
    expect(instance.onModuleInit).toHaveBeenCalled();
    await app.close();
  });

  it('should call onModuleInit once when a factory provider returns another provider', async () => {
    const module = await Test.createTestingModule({
      providers: [
        TestInjectable,
        {
          provide: 'ALIAS',
          useFactory: (instance: TestInjectable) => instance,
          inject: [TestInjectable],
        },
      ],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    const instance = module.get(TestInjectable);
    expect(module.get('ALIAS')).toBe(instance);
    expect(instance.onModuleInit).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('should not throw an error when onModuleInit is null', async () => {
    const module = await Test.createTestingModule({
      providers: [{ provide: 'TEST', useValue: { onModuleInit: null } }],
    }).compile();

    const app = module.createNestApplication();
    await app.init().then(obj => expect(obj).not.toBeUndefined());
    await app.close();
  });

  it('should not throw an error when onModuleInit is undefined', async () => {
    const module = await Test.createTestingModule({
      providers: [{ provide: 'TEST', useValue: { onModuleInit: undefined } }],
    }).compile();

    const app = module.createNestApplication();
    await app.init().then(obj => expect(obj).not.toBeUndefined());
    await app.close();
  });

  it('should sort modules by distance (topological sort) - DESC order', async () => {
    @Injectable()
    class CC implements OnModuleInit {
      public field: string;

      async onModuleInit() {
        this.field = 'c-field';
      }
    }

    @Module({})
    class C {
      static forRoot() {
        return {
          module: C,
          global: true,
          providers: [
            {
              provide: CC,
              useValue: new CC(),
            },
          ],
          exports: [CC],
        };
      }
    }

    @Injectable()
    class BB implements OnModuleInit {
      public field: string;
      constructor(private cc: CC) {}

      async onModuleInit() {
        this.field = this.cc.field + '_b-field';
      }
    }

    @Module({
      providers: [BB],
      exports: [BB],
    })
    class B {}

    @Injectable()
    class AA implements OnModuleInit {
      public field: string;
      constructor(private bb: BB) {}

      async onModuleInit() {
        this.field = this.bb.field + '_a-field';
      }
    }
    @Module({
      imports: [B],
      providers: [AA],
    })
    class A {}

    @Module({
      imports: [A, C.forRoot()],
    })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const app = module.createNestApplication();
    await app.init();

    const instance = module.get(AA);
    expect(instance.field).toBe('c-field_b-field_a-field');
    await app.close();
  });

  it('should call onModuleInit of an imported module first when a longer import path also leads to it', async () => {
    @Injectable()
    class DatabaseService implements OnModuleInit {
      onModuleInit = vi.fn();
    }

    @Module({
      providers: [DatabaseService],
      exports: [DatabaseService],
    })
    class DatabaseModule {}

    @Injectable()
    class UsersService implements OnModuleInit {
      constructor(private db: DatabaseService) {}
      onModuleInit = vi.fn();
    }

    @Module({
      imports: [DatabaseModule],
      providers: [UsersService],
      exports: [UsersService],
    })
    class UsersModule {}

    @Module({ imports: [UsersModule] })
    class PaymentsModule {}

    @Module({ imports: [PaymentsModule] })
    class OrdersModule {}

    const module = await Test.createTestingModule({
      imports: [DatabaseModule, UsersModule, OrdersModule],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    await app.close();

    const db = module.get(DatabaseService);
    const users = module.get(UsersService);
    expect(db.onModuleInit).toHaveBeenCalledBefore(users.onModuleInit);
  });

  it('should sort components within a single module by injection hierarchy - DESC order', async () => {
    @Injectable()
    class A implements OnModuleInit {
      onModuleInit = vi.fn();
    }

    @Injectable()
    class AHost implements OnModuleInit {
      constructor(private a: A) {}
      onModuleInit = vi.fn();
    }

    @Injectable()
    class Composition implements OnModuleInit {
      constructor(
        private a: A,
        private host: AHost,
      ) {}
      onModuleInit = vi.fn();
    }

    @Module({
      providers: [AHost, A, Composition],
    })
    class AModule {}

    const module = await Test.createTestingModule({
      imports: [AModule],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    await app.close();

    const child = module.get(A);
    const parent = module.get(AHost);
    const composition = module.get(Composition);
    expect(child.onModuleInit.mock.invocationCallOrder[0]).toBeLessThan(
      parent.onModuleInit.mock.invocationCallOrder[0],
    );
    expect(parent.onModuleInit.mock.invocationCallOrder[0]).toBeLessThan(
      composition.onModuleInit.mock.invocationCallOrder[0],
    );
  });

  it('should call onModuleInit of a property dependency first', async () => {
    const calls: string[] = [];

    @Injectable()
    class DatabaseService implements OnModuleInit {
      async onModuleInit() {
        await new Promise(resolve => setTimeout(resolve, 10));
        calls.push('database');
      }
    }

    @Injectable()
    class UsersService implements OnModuleInit {
      @Inject(DatabaseService)
      private readonly db: DatabaseService;

      onModuleInit() {
        calls.push('users');
      }
    }

    @Module({
      providers: [UsersService, DatabaseService],
    })
    class AModule {}

    const module = await Test.createTestingModule({
      imports: [AModule],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['database', 'users']);
  });

  it('should order global module hooks after imports and before feature modules', async () => {
    const calls: string[] = [];

    @Injectable()
    class Inner implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('init:inner');
      }
      onModuleDestroy() {
        calls.push('destroy:inner');
      }
    }
    @Module({ providers: [Inner], exports: [Inner] })
    class InnerModule {}

    @Injectable()
    class GlobalService implements OnModuleInit, OnModuleDestroy {
      constructor(private inner: Inner) {}
      onModuleInit() {
        calls.push('init:global');
      }
      onModuleDestroy() {
        calls.push('destroy:global');
      }
    }
    @Global()
    @Module({
      imports: [InnerModule],
      providers: [GlobalService],
      exports: [GlobalService],
    })
    class GlobalModule {}

    @Injectable()
    class Feature implements OnModuleInit, OnModuleDestroy {
      constructor(private globalService: GlobalService) {}
      onModuleInit() {
        calls.push('init:feature');
      }
      onModuleDestroy() {
        calls.push('destroy:feature');
      }
    }
    @Module({ providers: [Feature] })
    class FeatureModule {}
    @Module({ imports: [FeatureModule, GlobalModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual([
      'init:inner',
      'init:global',
      'init:feature',
      'destroy:feature',
      'destroy:global',
      'destroy:inner',
    ]);
  });

  it('should order global middleware hooks after imports and before feature modules', async () => {
    const calls: string[] = [];

    @Injectable()
    class Inner implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('init:inner');
      }
      onModuleDestroy() {
        calls.push('destroy:inner');
      }
    }
    @Module({ providers: [Inner], exports: [Inner] })
    class InnerModule {}

    @Injectable()
    class GlobalMiddleware
      implements NestMiddleware, OnModuleInit, OnModuleDestroy
    {
      constructor(private inner: Inner) {}
      use(req: any, res: any, next: () => void) {
        next();
      }
      onModuleInit() {
        calls.push('init:global-middleware');
      }
      onModuleDestroy() {
        calls.push('destroy:global-middleware');
      }
    }
    @Global()
    @Module({ imports: [InnerModule] })
    class GlobalModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(GlobalMiddleware).forRoutes('*');
      }
    }

    @Injectable()
    class Feature implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('init:feature');
      }
      onModuleDestroy() {
        calls.push('destroy:feature');
      }
    }
    @Module({ providers: [Feature] })
    class FeatureModule {}
    @Module({ imports: [FeatureModule, GlobalModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();
    expect(calls).toEqual([
      'init:inner',
      'init:global-middleware',
      'init:feature',
      'destroy:feature',
      'destroy:global-middleware',
      'destroy:inner',
    ]);
  });

  it('should order nested and shared global module hooks by dependencies', async () => {
    const calls: string[] = [];

    @Injectable()
    class Inner implements OnModuleInit {
      onModuleInit() {
        calls.push('inner');
      }
    }
    @Module({ providers: [Inner], exports: [Inner] })
    class InnerModule {}

    @Injectable()
    class G2Service implements OnModuleInit {
      constructor(private inner: Inner) {}
      onModuleInit() {
        calls.push('g2');
      }
    }
    @Global()
    @Module({
      imports: [InnerModule],
      providers: [G2Service],
      exports: [G2Service],
    })
    class G2Module {}

    @Injectable()
    class G1Service implements OnModuleInit {
      constructor(private g2: G2Service) {}
      onModuleInit() {
        calls.push('g1');
      }
    }
    @Global()
    @Module({
      imports: [G2Module, InnerModule],
      providers: [G1Service],
      exports: [G1Service],
    })
    class G1Module {}

    @Injectable()
    class Feature implements OnModuleInit {
      constructor(private g1: G1Service) {}
      onModuleInit() {
        calls.push('feature');
      }
    }
    @Module({ providers: [Feature] })
    class FeatureModule {}
    @Module({ imports: [FeatureModule, G1Module] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['inner', 'g2', 'g1', 'feature']);
  });

  it('should init a global module before imports of another one that use it', async () => {
    const calls: string[] = [];

    @Injectable()
    class Config implements OnModuleInit {
      onModuleInit() {
        calls.push('config');
      }
    }
    @Global()
    @Module({ providers: [Config], exports: [Config] })
    class ConfigModule {}

    @Injectable()
    class Db implements OnModuleInit {
      constructor(private config: Config) {}
      onModuleInit() {
        calls.push('db');
      }
    }
    @Module({ providers: [Db], exports: [Db] })
    class DbModule {}

    @Global()
    @Module({ imports: [DbModule] })
    class CoreModule {}
    @Module({ imports: [ConfigModule, CoreModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['config', 'db']);
  });

  it('should init a global module before a global import of another one that uses it', async () => {
    const calls: string[] = [];

    @Injectable()
    class Config implements OnModuleInit {
      onModuleInit() {
        calls.push('config');
      }
    }
    @Global()
    @Module({ providers: [Config], exports: [Config] })
    class ConfigModule {}

    @Injectable()
    class Db implements OnModuleInit {
      constructor(private config: Config) {}
      onModuleInit() {
        calls.push('db');
      }
    }
    @Global()
    @Module({ providers: [Db], exports: [Db] })
    class DbModule {}

    @Global()
    @Module({ imports: [DbModule] })
    class CoreModule {}
    @Module({ imports: [ConfigModule, CoreModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['config', 'db']);
  });

  it('should init a global module with a plain import before another global module that uses it', async () => {
    const calls: string[] = [];

    @Injectable()
    class Http {}
    @Module({ providers: [Http], exports: [Http] })
    class HttpModule {}

    @Injectable()
    class Config implements OnModuleInit {
      constructor(private http: Http) {}
      onModuleInit() {
        calls.push('config');
      }
    }
    @Global()
    @Module({ imports: [HttpModule], providers: [Config], exports: [Config] })
    class ConfigModule {}

    @Injectable()
    class Prisma implements OnModuleInit {
      constructor(private config: Config) {}
      onModuleInit() {
        calls.push('prisma');
      }
    }
    @Global()
    @Module({ providers: [Prisma], exports: [Prisma] })
    class PrismaModule {}

    @Module({ imports: [ConfigModule, PrismaModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['config', 'prisma']);
  });

  it('should init a module re-exported by a global module before another global module that uses it', async () => {
    const calls: string[] = [];

    @Injectable()
    class Prisma implements OnModuleInit {
      onModuleInit() {
        calls.push('prisma');
      }
    }
    @Module({ providers: [Prisma], exports: [Prisma] })
    class PrismaModule {}

    @Global()
    @Module({ imports: [PrismaModule], exports: [PrismaModule] })
    class CoreModule {}

    @Injectable()
    class Cache implements OnModuleInit {
      constructor(private prisma: Prisma) {}
      onModuleInit() {
        calls.push('cache');
      }
    }
    @Global()
    @Module({ providers: [Cache], exports: [Cache] })
    class CacheModule {}

    @Module({ imports: [CacheModule, CoreModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['prisma', 'cache']);
  });

  it('should init a global module before an import of it that uses it through another global module', async () => {
    const calls: string[] = [];

    @Injectable()
    class Config implements OnModuleInit {
      onModuleInit() {
        calls.push('config');
      }
    }

    @Injectable()
    class Prisma implements OnModuleInit {
      constructor(private config: Config) {}
      onModuleInit() {
        calls.push('prisma');
      }
    }
    @Global()
    @Module({ providers: [Prisma], exports: [Prisma] })
    class PrismaModule {}

    @Injectable()
    class Auth implements OnModuleInit {
      constructor(private prisma: Prisma) {}
      onModuleInit() {
        calls.push('auth');
      }
    }
    @Module({ providers: [Auth] })
    class AuthModule {}

    @Global()
    @Module({ imports: [AuthModule], providers: [Config], exports: [Config] })
    class CoreModule {}

    @Module({ imports: [CoreModule, PrismaModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['config', 'prisma', 'auth']);
  });

  it('should keep the order of global modules that inject from each other', async () => {
    const calls: string[] = [];

    @Injectable()
    class Config implements OnModuleInit {
      onModuleInit() {
        calls.push('config');
      }
    }

    @Injectable()
    class Prisma implements OnModuleInit {
      constructor(private config: Config) {}
      onModuleInit() {
        calls.push('prisma');
      }
    }
    @Global()
    @Module({ providers: [Prisma], exports: [Prisma] })
    class PrismaModule {}

    @Injectable()
    class Audit implements OnModuleInit {
      constructor(private prisma: Prisma) {}
      onModuleInit() {
        calls.push('audit');
      }
    }
    @Global()
    @Module({ providers: [Config, Audit], exports: [Config] })
    class CoreModule {}

    @Module({ imports: [CoreModule, PrismaModule] })
    class AppModule {}

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    await app.close();

    expect(calls).toEqual(['config', 'audit', 'prisma']);
  });
});
