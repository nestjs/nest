import {
  INestApplication,
  NestApplicationOptions,
  RouteConflictPolicyLevel,
} from '@nestjs/common';
import { RouteConflictException } from '@nestjs/core/errors/exceptions/route-conflict.exception.js';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DuplicateModule } from '../src/duplicate/duplicate.module.js';
import { HeadAfterGetModule } from '../src/head-after-get/head-after-get.module.js';
import { HostPatternModule } from '../src/host-pattern/host-pattern.module.js';
import { MultiUserModule } from '../src/multi-user/multi-user.module.js';
import { PathCaseModule } from '../src/path-case/path-case.module.js';
import { PercentEncodedModule } from '../src/percent-encoded/percent-encoded.module.js';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

interface CapturedLogger {
  warnings: string[];
  logger: {
    log(message: any, ...rest: any[]): void;
    warn(message: any, ...rest: any[]): void;
    error(message: any, ...rest: any[]): void;
    debug(message: any, ...rest: any[]): void;
    verbose(message: any, ...rest: any[]): void;
    fatal(message: any, ...rest: any[]): void;
  };
}

function createCaptureLogger(): CapturedLogger {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      log: () => {},
      warn: (message: any) => warnings.push(String(message)),
      error: () => {},
      debug: () => {},
      verbose: () => {},
      fatal: () => {},
    },
  };
}

async function buildApp(
  moduleClass: any,
  options: NestApplicationOptions,
  capture: CapturedLogger,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [moduleClass],
  }).compile();

  const app = moduleRef.createNestApplication(options);
  app.useLogger(capture.logger);
  return app;
}

interface MultiUserCase {
  description: string;
  duplicate?: RouteConflictPolicyLevel;
  shadow?: RouteConflictPolicyLevel;
  expectsBoot: boolean;
  expectedWarnings: number;
}

// MultiUserModule resolves to 4 routes; on the order-sensitive Express
// adapter, `GET /users/:userId` is registered first and shadows two
// later routes: `GET /users/me` and `GET /users/images`. There are no
// duplicates in this fixture, so duplicate-axis policies never fire.
const SHADOW_PAIRS_IN_MULTI_USER = 2;

const MULTI_USER_CASES: MultiUserCase[] = [
  {
    description: 'unset policy leaves the silent shadow in place',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=off, shadow=off is silent',
    duplicate: 'off',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=off, shadow=warn logs one warning per shadow pair',
    duplicate: 'off',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description: 'duplicate=off, shadow=error aborts bootstrap',
    duplicate: 'off',
    shadow: 'error',
    expectsBoot: false,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=warn, shadow=off has nothing to warn about',
    duplicate: 'warn',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=warn, shadow=warn warns only on shadow pairs',
    duplicate: 'warn',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description:
      'duplicate=error, shadow=off boots because no duplicates exist',
    duplicate: 'error',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=error, shadow=warn boots and warns on shadows only',
    duplicate: 'error',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description: 'duplicate=error, shadow=error aborts bootstrap',
    duplicate: 'error',
    shadow: 'error',
    expectsBoot: false,
    expectedWarnings: 0,
  },
];

describe('Route conflict policy (Express, declaration strategy)', () => {
  describe('multi-user fixture (cross-controller shadow)', () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    MULTI_USER_CASES.forEach(testCase => {
      it(testCase.description, async () => {
        const conflictPolicy =
          testCase.duplicate === undefined && testCase.shadow === undefined
            ? undefined
            : { duplicate: testCase.duplicate, shadow: testCase.shadow };

        const capture = createCaptureLogger();
        const builtApp = await buildApp(
          MultiUserModule,
          { routeConflictPolicy: conflictPolicy },
          capture,
        );

        if (testCase.expectsBoot) {
          await builtApp.init();
          app = builtApp;
          expect(capture.warnings).toHaveLength(testCase.expectedWarnings);
        } else {
          await expect(builtApp.init()).rejects.toThrow();
        }
      });
    });

    it('with no policy, `/users/me` is silently routed to `:userId`', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(MultiUserModule, {}, capture);
      await listenOnLoopback(app);

      const meResponse = await request(app.getHttpServer()).get('/users/me');
      expect(meResponse.status).toBe(200);
      expect(meResponse.body).toEqual({ handler: 'byId', userId: 'me' });

      const imagesResponse = await request(app.getHttpServer()).get(
        '/users/images',
      );
      expect(imagesResponse.status).toBe(200);
      expect(imagesResponse.body).toEqual({
        handler: 'byId',
        userId: 'images',
      });
    });

    it('with shadow=warn, the warning message names both endpoints', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        MultiUserModule,
        { routeConflictPolicy: { shadow: 'warn' } },
        capture,
      );
      await listenOnLoopback(app);

      const joined = capture.warnings.join('\n');
      expect(joined).toContain('/users/me');
      expect(joined).toContain('/users/images');
      expect(joined).toContain('/users/:userId');
    });
  });

  describe('duplicate fixture', () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    it('with duplicate=off, both controllers boot and the first one wins', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        DuplicateModule,
        { routeConflictPolicy: { duplicate: 'off' } },
        capture,
      );
      await listenOnLoopback(app);

      const response = await request(app.getHttpServer()).get('/users/me');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ from: 'A' });
      expect(capture.warnings).toHaveLength(0);
    });

    it('with duplicate=warn, a single warning is emitted', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        DuplicateModule,
        { routeConflictPolicy: { duplicate: 'warn' } },
        capture,
      );
      await listenOnLoopback(app);

      expect(capture.warnings).toHaveLength(1);
      expect(capture.warnings[0]).toContain('/users/me');
    });

    it('with duplicate=error, bootstrap is aborted', async () => {
      const capture = createCaptureLogger();
      const builtApp = await buildApp(
        DuplicateModule,
        { routeConflictPolicy: { duplicate: 'error' } },
        capture,
      );
      await expect(builtApp.init()).rejects.toThrow();
    });

    it('with only shadow=error, the duplicate-only fixture still boots', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        DuplicateModule,
        { routeConflictPolicy: { shadow: 'error' } },
        capture,
      );
      await listenOnLoopback(app);
      expect(capture.warnings).toHaveLength(0);
    });
  });

  describe('host pattern fixture', () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    it('with no policy, `admin.example.com` is silently routed to `:tenant.example.com`', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(HostPatternModule, {}, capture);
      await listenOnLoopback(app);

      const response = await request(app.getHttpServer())
        .get('/users')
        .set('Host', 'admin.example.com');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ from: 'tenant' });
    });

    it('with shadow=warn, the shadowed host-bound route is reported', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        HostPatternModule,
        { routeConflictPolicy: { shadow: 'warn' } },
        capture,
      );
      await listenOnLoopback(app);

      expect(capture.warnings).toHaveLength(1);
      expect(capture.warnings[0]).toContain('AdminController#findAll');
      expect(capture.warnings[0]).toContain('TenantController#findAll');
    });

    it('with shadow=error, bootstrap is aborted', async () => {
      const capture = createCaptureLogger();
      const builtApp = await buildApp(
        HostPatternModule,
        { routeConflictPolicy: { shadow: 'error' } },
        capture,
      );
      await expect(builtApp.init()).rejects.toThrow();
    });
  });

  describe('path case fixture', () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    it('with duplicate=warn, shadow=warn, warns of the duplicate and of the shadow, as Express matches paths in any case', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        PathCaseModule,
        { routeConflictPolicy: { duplicate: 'warn', shadow: 'warn' } },
        capture,
      );
      await listenOnLoopback(app);

      expect(capture.warnings).toEqual([
        'Duplicate route: GET /users is registered by both LowerUsersController#lower and UpperUsersController#upper.',
        'Route GET /Orders/pending (UpperOrdersController#pending) is shadowed by GET /orders/:id (LowerOrdersController#byId). The first-registered route will match all matching requests on order-sensitive adapters.',
      ]);

      const usersResponse = await request(app.getHttpServer()).get('/Users');
      expect(usersResponse.status).toBe(200);
      expect(usersResponse.body).toEqual({ handler: 'lower' });

      const ordersResponse = await request(app.getHttpServer()).get(
        '/Orders/pending',
      );
      expect(ordersResponse.status).toBe(200);
      expect(ordersResponse.body).toEqual({ handler: 'byId', id: 'pending' });
    });

    it('with duplicate=error, aborts bootstrap for paths that differ by case only', async () => {
      const capture = createCaptureLogger();
      const builtApp = await buildApp(
        PathCaseModule,
        { routeConflictPolicy: { duplicate: 'error', shadow: 'off' } },
        capture,
      );
      await expect(builtApp.init()).rejects.toThrow(
        'Duplicate route: GET /users is registered by both LowerUsersController#lower and UpperUsersController#upper.',
      );
    });
  });

  describe('percent-encoded fixture', () => {
    let app: INestApplication | undefined;

    afterEach(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    it('with duplicate=warn, reports percent-encoded text that differs by the case of its hex digits', async () => {
      const capture = createCaptureLogger();
      app = await buildApp(
        PercentEncodedModule,
        { routeConflictPolicy: { duplicate: 'warn' } },
        capture,
      );
      await listenOnLoopback(app);

      expect(capture.warnings).toEqual([
        'Duplicate route: GET /encoded/%2F is registered by both UpperHexController#upperHex and LowerHexController#lowerHex.',
      ]);

      const response = await request(app.getHttpServer()).get('/encoded/%2f');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ handler: 'upperHex' });
    });
  });

  describe('with a HEAD route declared after a GET route on the same path', () => {
    it('aborts bootstrap with shadow=error, as Express answers HEAD requests with the GET handler', async () => {
      const app = await buildApp(
        HeadAfterGetModule,
        { routeConflictPolicy: { shadow: 'error' } },
        createCaptureLogger(),
      );

      await expect(app.init()).rejects.toThrow(RouteConflictException);
      await app.close();
    });
  });
});
