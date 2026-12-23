import {
  Global,
  Injectable,
  Module,
  OnModuleDestroy,
  OnModuleInit,
  forwardRef,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

describe('Global module lifecycle order', () => {
  it('should init a module imported by @Global() before the global module, and destroy it after (#19015)', async () => {
    const calls: string[] = [];

    @Injectable()
    class Db implements OnModuleInit, OnModuleDestroy {
      connected = false;

      onModuleInit() {
        this.connected = true;
        calls.push('db:init');
      }

      onModuleDestroy() {
        calls.push('db:destroy');
        this.connected = false;
      }
    }

    @Module({
      providers: [Db],
      exports: [Db],
    })
    class DbModule {}

    @Injectable()
    class Config implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly db: Db) {}

      onModuleInit() {
        calls.push('config:init');
        expect(this.db.connected).toBe(true);
      }

      onModuleDestroy() {
        calls.push('config:destroy');
        expect(this.db.connected).toBe(true);
      }
    }

    @Global()
    @Module({
      imports: [DbModule],
      providers: [Config],
      exports: [Config],
    })
    class ConfigModule {}

    @Module({
      imports: [ConfigModule],
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toEqual([
      'db:init',
      'config:init',
      'config:destroy',
      'db:destroy',
    ]);
  });

  it('should init transitive imports of a @Global() module before it', async () => {
    const calls: string[] = [];

    @Injectable()
    class Driver implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('driver:init');
      }
      onModuleDestroy() {
        calls.push('driver:destroy');
      }
    }

    @Module({ providers: [Driver], exports: [Driver] })
    class DriverModule {}

    @Injectable()
    class Db implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly driver: Driver) {}
      onModuleInit() {
        calls.push('db:init');
      }
      onModuleDestroy() {
        calls.push('db:destroy');
      }
    }

    @Module({
      imports: [DriverModule],
      providers: [Db],
      exports: [Db],
    })
    class DbModule {}

    @Injectable()
    class Config implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly db: Db) {}
      onModuleInit() {
        calls.push('config:init');
      }
      onModuleDestroy() {
        calls.push('config:destroy');
      }
    }

    @Global()
    @Module({
      imports: [DbModule],
      providers: [Config],
      exports: [Config],
    })
    class ConfigModule {}

    @Module({ imports: [ConfigModule] })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toEqual([
      'driver:init',
      'db:init',
      'config:init',
      'config:destroy',
      'db:destroy',
      'driver:destroy',
    ]);
  });

  it('should still init a @Global() module before a regular module that uses it (#14110)', async () => {
    @Injectable()
    class CC implements OnModuleInit {
      public field: string;

      onModuleInit() {
        this.field = 'c-field';
      }
    }

    @Global()
    @Module({
      providers: [CC],
      exports: [CC],
    })
    class C {}

    @Injectable()
    class BB implements OnModuleInit {
      public field: string;
      constructor(private cc: CC) {}

      onModuleInit() {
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

      onModuleInit() {
        this.field = this.bb.field + '_a-field';
      }
    }

    @Module({
      imports: [B],
      providers: [AA],
    })
    class A {}

    @Module({
      imports: [A, C],
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();

    expect(moduleRef.get(AA).field).toBe('c-field_b-field_a-field');
    await moduleRef.close();
  });

  it('should init a @Global() module before consumers and after its own imports', async () => {
    const calls: string[] = [];

    @Injectable()
    class Db implements OnModuleInit, OnModuleDestroy {
      connected = false;
      onModuleInit() {
        this.connected = true;
        calls.push('db:init');
      }
      onModuleDestroy() {
        calls.push('db:destroy');
        this.connected = false;
      }
    }

    @Module({ providers: [Db], exports: [Db] })
    class DbModule {}

    @Injectable()
    class Config implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly db: Db) {}
      onModuleInit() {
        calls.push('config:init');
        expect(this.db.connected).toBe(true);
      }
      onModuleDestroy() {
        calls.push('config:destroy');
        expect(this.db.connected).toBe(true);
      }
    }

    @Global()
    @Module({
      imports: [DbModule],
      providers: [Config],
      exports: [Config],
    })
    class ConfigModule {}

    @Injectable()
    class Feature implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly config: Config) {}
      onModuleInit() {
        calls.push('feature:init');
      }
      onModuleDestroy() {
        calls.push('feature:destroy');
      }
    }

    @Module({
      providers: [Feature],
    })
    class FeatureModule {}

    @Module({
      imports: [ConfigModule, FeatureModule],
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toEqual([
      'db:init',
      'config:init',
      'feature:init',
      'feature:destroy',
      'config:destroy',
      'db:destroy',
    ]);
  });

  it('should honor dynamic global: true the same way as @Global()', async () => {
    const calls: string[] = [];

    @Injectable()
    class Db implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('db:init');
      }
      onModuleDestroy() {
        calls.push('db:destroy');
      }
    }

    @Module({ providers: [Db], exports: [Db] })
    class DbModule {}

    @Injectable()
    class Config implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly db: Db) {}
      onModuleInit() {
        calls.push('config:init');
      }
      onModuleDestroy() {
        calls.push('config:destroy');
      }
    }

    @Module({})
    class ConfigModule {
      static forRoot() {
        return {
          module: ConfigModule,
          global: true,
          imports: [DbModule],
          providers: [Config],
          exports: [Config],
        };
      }
    }

    @Module({ imports: [ConfigModule.forRoot()] })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toEqual([
      'db:init',
      'config:init',
      'config:destroy',
      'db:destroy',
    ]);
  });

  it('should init a @Global() module imported by another @Global() module first', async () => {
    const calls: string[] = [];

    @Injectable()
    class Inner implements OnModuleInit, OnModuleDestroy {
      onModuleInit() {
        calls.push('inner:init');
      }
      onModuleDestroy() {
        calls.push('inner:destroy');
      }
    }

    @Global()
    @Module({
      providers: [Inner],
      exports: [Inner],
    })
    class InnerGlobalModule {}

    @Injectable()
    class Outer implements OnModuleInit, OnModuleDestroy {
      constructor(private readonly inner: Inner) {}
      onModuleInit() {
        calls.push('outer:init');
      }
      onModuleDestroy() {
        calls.push('outer:destroy');
      }
    }

    @Global()
    @Module({
      imports: [InnerGlobalModule],
      providers: [Outer],
      exports: [Outer],
    })
    class OuterGlobalModule {}

    @Module({ imports: [OuterGlobalModule] })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toEqual([
      'inner:init',
      'outer:init',
      'outer:destroy',
      'inner:destroy',
    ]);
  });

  it('should not infinite-loop when a @Global() module and an import form a cycle', async () => {
    const calls: string[] = [];

    @Injectable()
    class Leaf implements OnModuleInit {
      onModuleInit() {
        calls.push('leaf:init');
      }
    }

    @Injectable()
    class Root implements OnModuleInit {
      onModuleInit() {
        calls.push('global:init');
      }
    }

    @Module({
      imports: [forwardRef(() => GlobalCyclicModule)],
      providers: [Leaf],
      exports: [Leaf],
    })
    class CyclicImportModule {}

    @Global()
    @Module({
      imports: [forwardRef(() => CyclicImportModule)],
      providers: [Root],
      exports: [Root],
    })
    class GlobalCyclicModule {}

    @Module({ imports: [GlobalCyclicModule] })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();
    await moduleRef.close();

    expect(calls).toContain('leaf:init');
    expect(calls).toContain('global:init');
  });
});
