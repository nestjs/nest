import {
  Controller,
  Get,
  type INestApplication,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import request from 'supertest';
import { adapters, createApp, markMiddleware } from '../src/adapters.js';

// With header, media type and custom versioning, the versions of a path are
// mounted on the same path, so a middleware bound to the routes of one
// version must run for the requests of that version only.

@Controller({ path: 'items', version: VERSION_NEUTRAL })
class NeutralController {
  @Get()
  list() {
    return 'neutral';
  }
}

@Controller({ path: 'items', version: '1' })
class V1Controller {
  @Get()
  list() {
    return 'v1';
  }
}

@Controller({ path: 'items', version: ['2', '3'] })
class V2Controller {
  @Get()
  list() {
    return 'v2';
  }
}

@Module({ controllers: [V1Controller, V2Controller, NeutralController] })
class VersionedMiddlewareModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(markMiddleware).forRoutes(V2Controller);
  }
}

const versioning = [
  {
    type: 'header',
    options: { type: VersioningType.HEADER, header: 'v' },
    version: (v: string) => ({ v }),
  },
  {
    type: 'media type',
    options: { type: VersioningType.MEDIA_TYPE, key: 'v=' },
    version: (v: string) => ({ accept: `application/json;v=${v}` }),
  },
  {
    type: 'custom',
    options: {
      type: VersioningType.CUSTOM,
      extractor: (req: any) => (req.headers ?? req.raw.headers)['x-version'],
    },
    version: (v: string) => ({ 'x-version': v }),
  },
] as const;

describe.each(adapters('express', 'fastify', 'node'))(
  'Middleware bound to a versioned controller (%s)',
  name => {
    let app: INestApplication;

    afterEach(async () => {
      await app.close();
    });

    describe.each(versioning)(
      'with $type versioning',
      ({ options, version }) => {
        beforeEach(async () => {
          app = await createApp(name, VersionedMiddlewareModule, app =>
            app.enableVersioning(options as any),
          );
        });

        const get = (v?: string) =>
          request(app.getHttpServer())
            .get('/items')
            .set(v ? version(v) : {});

        it.each(['2', '3'])(
          'should run the middleware for version %s',
          async v => {
            const response = await get(v);
            expect(response.text).toBe('v2');
            expect(response.headers['x-middleware']).toBe('ran');
          },
        );

        it('should not run the middleware for another version', async () => {
          const response = await get('1');
          expect(response.text).toBe('v1');
          expect(response.headers['x-middleware']).toBeUndefined();
        });

        it('should not run the middleware for a request with no version', async () => {
          const response = await get();
          expect(response.text).toBe('neutral');
          expect(response.headers['x-middleware']).toBeUndefined();
        });
      },
    );
  },
);
