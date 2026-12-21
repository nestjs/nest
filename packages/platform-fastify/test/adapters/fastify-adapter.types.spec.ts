import type {
  FastifyCorsOptions,
  FastifyCorsOptionsDelegateCallback,
} from '@fastify/cors';
import type { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NestNodeApplication } from '@nestjs/platform-node';
import type { TestingModule } from '@nestjs/testing';
import type { FastifyRequest } from 'fastify';
import { FastifyAdapter, type NestFastifyApplication } from '../../index.js';

class AppModule {}

// Existing subclasses keeping the previous narrow signature still compile (method bivariance)
class NarrowFastifyAdapter extends FastifyAdapter {
  public override enableCors(options?: FastifyCorsOptions) {
    super.enableCors(options);
  }
}

class WidenedFastifyAdapter extends FastifyAdapter {
  public override enableCors(
    options?: FastifyCorsOptions | FastifyCorsOptionsDelegateCallback,
  ) {
    super.enableCors(options);
  }
}

describe('FastifyAdapter enableCors() types', () => {
  it('should accept options and callback delegators on NestFastifyApplication', () => {
    const checkApp = (app: NestFastifyApplication) => {
      app.enableCors();
      app.enableCors(undefined);
      app.enableCors({ origin: '*', hook: 'preHandler' });
      app.enableCors({
        delegator: async (req: FastifyRequest) => ({
          origin: Boolean(req.headers.origin),
        }),
      });
      app.enableCors((req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        expectTypeOf(cb).toEqualTypeOf<
          Parameters<FastifyCorsOptionsDelegateCallback>[1]
        >();
        cb(null, { origin: Boolean(req.headers.origin) });
      });
      app.enableCors(async (req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        cb(null, { origin: req.headers.origin ?? false });
      });

      const delegate: FastifyCorsOptionsDelegateCallback = (_req, cb) => {
        cb(null, { origin: true });
      };
      app.enableCors(delegate);
    };

    const checkInferred = async (
      factory: typeof NestFactory,
      moduleRef: TestingModule,
    ) => {
      const app = await factory.create(AppModule, new FastifyAdapter());
      app.enableCors((req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        cb(null, { origin: Boolean(req.headers.origin) });
      });

      const testApp = moduleRef.createNestApplication(new FastifyAdapter());
      testApp.enableCors((req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        cb(null, { origin: Boolean(req.headers.origin) });
      });
    };

    const checkUnion = (
      app:
        NestExpressApplication | NestFastifyApplication | NestNodeApplication,
    ) => {
      app.enableCors();
      app.enableCors({ origin: '*' });
      app.enableCors((_req, cb) => cb(null, { origin: '*' }));
    };

    expectTypeOf(checkApp).toBeFunction();
    expectTypeOf(checkInferred).toBeFunction();
    expectTypeOf(checkUnion).toBeFunction();
    expectTypeOf<
      Parameters<NestFastifyApplication['enableCors']>
    >().toEqualTypeOf<
      [options?: FastifyCorsOptions | FastifyCorsOptionsDelegateCallback]
    >();
  });

  it('should accept options and callback delegators on FastifyAdapter', () => {
    const checkAdapter = (adapter: FastifyAdapter) => {
      adapter.enableCors();
      adapter.enableCors({ origin: '*' });
      adapter.enableCors((req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        expectTypeOf(cb).toEqualTypeOf<
          Parameters<FastifyCorsOptionsDelegateCallback>[1]
        >();
        cb(null, { origin: Boolean(req.headers.origin) });
      });
      adapter.enableCors(async (req, cb) => {
        expectTypeOf(req).toEqualTypeOf<FastifyRequest>();
        cb(null, { origin: req.headers.origin ?? false });
      });
    };

    expectTypeOf(checkAdapter).toBeFunction();
    expectTypeOf<NarrowFastifyAdapter>().toExtend<FastifyAdapter>();
    expectTypeOf<WidenedFastifyAdapter>().toExtend<FastifyAdapter>();
    expectTypeOf<Parameters<FastifyAdapter['enableCors']>>().toEqualTypeOf<
      [options?: FastifyCorsOptions | FastifyCorsOptionsDelegateCallback]
    >();
  });
});
