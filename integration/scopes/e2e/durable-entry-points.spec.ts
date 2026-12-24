import {
  Controller,
  Get,
  Inject,
  Injectable,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestMiddleware,
  Scope,
} from '@nestjs/common';
import {
  ContextId,
  ContextIdFactory,
  HostComponentInfo,
  REQUEST,
} from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

@Injectable({ scope: Scope.REQUEST, durable: true })
class TenantConnection {
  constructor(@Inject(REQUEST) readonly tenant: any) {}
}

@Injectable()
class TenantMiddleware implements NestMiddleware {
  constructor(private readonly connection: TenantConnection) {}

  use(_req: any, res: any, next: () => void) {
    res.setHeader('x-connection', JSON.stringify(this.connection.tenant ?? {}));
    next();
  }
}

@Injectable({ scope: Scope.REQUEST })
class CurrentUser {
  constructor(@Inject(REQUEST) private readonly request: any) {}

  get name() {
    return this.request.headers['x-user'];
  }

  get tenantId() {
    return this.request.tenantId;
  }
}

@Injectable()
class UserMiddleware implements NestMiddleware {
  constructor(private readonly user: CurrentUser) {}

  use(_req: any, res: any, next: () => void) {
    res.setHeader('x-middleware-user', String(this.user.name));
    next();
  }
}

@Controller()
class UserController {
  constructor(private readonly user: CurrentUser) {}

  @Get('user')
  getUser() {
    return { name: this.user.name, tenantId: this.user.tenantId };
  }
}

@Module({
  controllers: [UserController],
  providers: [TenantConnection, CurrentUser],
})
class AppModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware, UserMiddleware).forRoutes('user');
  }
}

describe('Request-scoped providers after a durable entry point', () => {
  const tenants = new Map<string, ContextId>();
  const getTenantId = (req: any) => {
    const tenantId = req.headers['x-tenant-id'];
    if (!tenants.has(tenantId)) {
      tenants.set(tenantId, ContextIdFactory.create());
    }
    return tenants.get(tenantId)!;
  };
  let app: INestApplication;

  beforeEach(async () => {
    tenants.clear();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await listenOnLoopback(app);
  });

  afterEach(async () => {
    ContextIdFactory.apply(undefined!);
    await app.close();
  });

  const getUser = (tenantId: string, user: string) =>
    request(app.getHttpServer())
      .get('/user')
      .set({ 'x-tenant-id': tenantId, 'x-user': user });

  it('should inject the request when the strategy has a payload', async () => {
    ContextIdFactory.apply({
      attach: (contextId: ContextId, req: any) => {
        const tenantContextId = getTenantId(req);
        return {
          resolve: (info: HostComponentInfo) =>
            info.isTreeDurable ? tenantContextId : contextId,
          payload: { tenantId: req.headers['x-tenant-id'] },
        };
      },
    });

    for (const [tenantId, user] of [
      ['1', 'alice'],
      ['2', 'bob'],
      ['1', 'carol'],
    ]) {
      const res = await getUser(tenantId, user);

      expect(res.body).toEqual({ name: user, tenantId });
      expect(res.headers['x-middleware-user']).toBe(user);
      // The durable provider still gets the payload alone
      expect(res.headers['x-connection']).toBe(JSON.stringify({ tenantId }));
    }
  });

  it('should inject the request when the strategy has no payload', async () => {
    ContextIdFactory.apply({
      attach: (contextId: ContextId, req: any) => {
        const tenantContextId = getTenantId(req);
        return (info: HostComponentInfo) =>
          info.isTreeDurable ? tenantContextId : contextId;
      },
    });

    const res = await getUser('1', 'alice');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: 'alice' });
    expect(res.headers['x-middleware-user']).toBe('alice');
  });
});
