import {
  All,
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  Post,
  RequestMethod,
  Type,
  VersioningType,
} from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

@Controller('docs')
class DocsController {
  @Get('admin')
  admin() {
    return RETURN_VALUE;
  }

  @Get(':id.json')
  json() {
    return RETURN_VALUE;
  }
}

@Controller('files')
class FilesController {
  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }

  @Get('{*path}')
  findAll() {
    return RETURN_VALUE;
  }
}

@Controller({ path: 'accounts', version: '1' })
class AccountsV1Controller {
  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller({ path: 'accounts', version: '2' })
class AccountsV2Controller {
  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }
}

@Controller('users')
class UsersController {
  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller('invoices')
class InvoicesController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }
}

@Controller(':tenant')
class TenantPagesController {
  @Get('*')
  findPage() {
    return RETURN_VALUE;
  }
}

@Controller('a')
class OptionalIdController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }

  @Get('{:id}')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller()
class RootController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }
}

@Controller('{/:lang}')
class LocalizedController {
  @Get()
  findPage() {
    return RETURN_VALUE;
  }
}

@Controller('shop')
class ShopController {
  @Get('admin/reports')
  findReports() {
    return RETURN_VALUE;
  }

  @Post('admin/reports')
  createReport() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller('shop')
class ShopWithAllController {
  @All(':id')
  handle() {
    return RETURN_VALUE;
  }
}

@Controller('media')
class LegacyWildcardController {
  @Get('favicon.ico')
  favicon() {
    return RETURN_VALUE;
  }

  @Get('*')
  everything() {
    return RETURN_VALUE;
  }
}

@Controller('media')
class AllLegacyWildcardController {
  @Get('favicon.ico')
  favicon() {
    return RETURN_VALUE;
  }

  @All('*')
  everything() {
    return RETURN_VALUE;
  }
}

@Controller('assets')
class WildcardController {
  @Get('health')
  health() {
    return RETURN_VALUE;
  }

  @Get('{*path}')
  everything() {
    return RETURN_VALUE;
  }
}

describe('Middleware - routes next to a parameterized route', () => {
  let app: INestApplication;

  const createApp = async (
    controllers: Type<any>[],
    beforeInit: (app: INestApplication) => void = () => {},
    adapter?: FastifyAdapter | NodeAdapter,
  ) => {
    @Module({ controllers })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req, res, next) => res.end(MIDDLEWARE_VALUE))
          .forRoutes(...controllers);
      }
    }

    app = (
      await Test.createTestingModule({ imports: [TestModule] }).compile()
    ).createNestApplication(adapter);
    beforeInit(app);
    await listenOnLoopback(app);
  };

  afterEach(async () => {
    await app.close();
  });

  describe.each([
    ['Express', () => undefined],
    ['Fastify', () => new FastifyAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run on "/docs/admin" next to "/docs/:id.json"`, async () => {
      await createApp([DocsController], undefined, createAdapter());
      await request(app.getHttpServer())
        .get('/docs/x.json')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/docs/admin')
        .expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on "/v2/accounts/me" next to "/v1/accounts/:id"`, async () => {
      await createApp(
        [AccountsV1Controller, AccountsV2Controller],
        app => app.enableVersioning({ type: VersioningType.URI }),
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/v1/accounts/1')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/v2/accounts/me')
        .expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on "/users/me" excluded from the global prefix next to "/api/users/:id"`, async () => {
      await createApp(
        [UsersController],
        app => app.setGlobalPrefix('api', { exclude: ['users/me'] }),
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/api/users/1')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/users/me')
        .expect(200, MIDDLEWARE_VALUE);
    });
  });

  describe.each([
    ['Express', () => undefined],
    ['Fastify', () => new FastifyAdapter()],
    ['node', () => new NodeAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run on the root route "/invoices" next to "/:tenant/*"`, async () => {
      await createApp(
        [InvoicesController, TenantPagesController],
        undefined,
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/acme/settings')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/invoices')
        .expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on the root route "/a" next to "/a/{:id}"`, async () => {
      await createApp([OptionalIdController], undefined, createAdapter());
      await request(app.getHttpServer())
        .get('/a/1')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/a')
        .expect(200, MIDDLEWARE_VALUE);
    });
  });

  // No Fastify here: it refuses a path that begins with "{"
  describe.each([
    ['Express', () => undefined],
    ['node', () => new NodeAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run on the root route "/", also requested as "//", next to "{/:lang}"`, async () => {
      await createApp(
        [RootController, LocalizedController],
        undefined,
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/en')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer()).get('/').expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('//')
        .expect(200, MIDDLEWARE_VALUE);
    });
  });

  it(`should run on "/files/a/b" next to "/files/:id"`, async () => {
    await createApp([FilesController]);
    await request(app.getHttpServer())
      .get('/files/a')
      .expect(200, MIDDLEWARE_VALUE);
    await request(app.getHttpServer())
      .get('/files/a/b')
      .expect(200, MIDDLEWARE_VALUE);
  });
});

describe('Middleware - a plain string next to a parameterized RequestMethod.ALL route', () => {
  let app: INestApplication;

  const createApp = async (
    controller: Type<any>,
    configure: (consumer: MiddlewareConsumer) => void,
    adapter?: NodeAdapter,
  ) => {
    @Module({ controllers: [controller] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        configure(consumer);
      }
    }

    app = (
      await Test.createTestingModule({ imports: [TestModule] }).compile()
    ).createNestApplication(adapter);
    await listenOnLoopback(app);
  };

  const middleware = (req, res, next) => res.end(MIDDLEWARE_VALUE);

  afterEach(async () => {
    await app.close();
  });

  describe.each([
    ['Express', () => undefined],
    ['node', () => new NodeAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run under "/shop/admin" next to "/shop/:id"`, async () => {
      await createApp(
        ShopController,
        consumer =>
          consumer
            .apply(middleware)
            .forRoutes(
              { path: 'shop/:id', method: RequestMethod.ALL },
              'shop/admin',
            ),
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/shop/admin')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .get('/shop/admin/reports')
        .expect(200, MIDDLEWARE_VALUE);
      await request(app.getHttpServer())
        .post('/shop/admin/reports')
        .expect(200, MIDDLEWARE_VALUE);
    });

    it('should run under the string next to a controller with an @All() route', async () => {
      await createApp(
        ShopWithAllController,
        consumer =>
          consumer
            .apply(middleware)
            .forRoutes(ShopWithAllController, 'shop/admin'),
        createAdapter(),
      );
      await request(app.getHttpServer())
        .get('/shop/admin/undeclared')
        .expect(200, MIDDLEWARE_VALUE);
    });
  });
});

describe('Middleware - a static route next to a wildcard route', () => {
  let app: INestApplication;
  let runs = 0;
  const countingMiddleware = (req, res, next) => {
    runs++;
    next();
  };

  const createApp = async (
    controller: Type<any>,
    adapter?: FastifyAdapter | NodeAdapter,
  ) => {
    @Module({ controllers: [controller] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(countingMiddleware).forRoutes(controller);
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = adapter
      ? moduleRef.createNestApplication(adapter)
      : moduleRef.createNestApplication();
    await listenOnLoopback(app);
  };

  const expectOneRun = async (path: string) => {
    runs = 0;
    await request(app.getHttpServer()).get(path).expect(200, RETURN_VALUE);
    expect(runs).toBe(1);
  };

  afterEach(async () => {
    await app.close();
  });

  describe.each([
    ['Express', () => undefined],
    ['Fastify', () => new FastifyAdapter()],
    ['node', () => new NodeAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run once on "/media/favicon.ico" next to "/media/*"`, async () => {
      await createApp(LegacyWildcardController, createAdapter());
      await expectOneRun('/media/favicon.ico');
      await expectOneRun('/media/anything');
    });

    it(`should run once on "/media/favicon.ico" next to the all-methods "/media/*"`, async () => {
      await createApp(AllLegacyWildcardController, createAdapter());
      await expectOneRun('/media/favicon.ico');
      await expectOneRun('/media/anything');
    });
  });

  // Fastify accepts "*" as a wildcard, not "{*path}"
  describe.each([
    ['Express', () => undefined],
    ['node', () => new NodeAdapter()],
  ])('with the %s adapter', (_, createAdapter) => {
    it(`should run once on "/assets/health" next to "/assets/{*path}"`, async () => {
      await createApp(WildcardController, createAdapter());
      await expectOneRun('/assets/health');
      await expectOneRun('/assets/anything');
    });
  });
});
