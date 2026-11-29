import {
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  RequestMethod,
  Version,
  VERSION_NEUTRAL,
  VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

@Controller()
class EmptyVersionController {
  @Version(['1', VERSION_NEUTRAL])
  @Get('neutral')
  neutral() {
    return 'neutral';
  }

  @Version(['1', VERSION_NEUTRAL])
  @Get('excluded')
  excluded() {
    return 'excluded';
  }
}

@Module({ controllers: [EmptyVersionController] })
class EmptyVersionModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req, res, next) => {
        res.setHeader('x-middleware', 'applied');
        next();
      })
      .exclude({
        path: 'excluded',
        method: RequestMethod.GET,
        version: ['1', VERSION_NEUTRAL],
      })
      .forRoutes('*');
  }
}

describe('Empty version', () => {
  describe.each<[string, VersioningOptions, Record<string, string>]>([
    [
      'header versioning',
      { type: VersioningType.HEADER, header: 'X-API-Version' },
      { 'X-API-Version': '' },
    ],
    [
      'media type versioning',
      { type: VersioningType.MEDIA_TYPE, key: 'v=' },
      { Accept: 'application/json;v=' },
    ],
  ])('with %s', (_, versioningOptions, headers) => {
    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [EmptyVersionModule],
      }).compile();

      app = moduleRef.createNestApplication();
      app.enableVersioning(versioningOptions);
      await listenOnLoopback(app);
    });

    afterAll(async () => {
      await app.close();
    });

    it('should serve a VERSION_NEUTRAL route like a request with no version', async () => {
      const res = await request(app.getHttpServer())
        .get('/neutral')
        .set(headers)
        .expect(200)
        .expect('neutral');
      expect(res.headers['x-middleware']).toBe('applied');
    });

    it('should honour exclude() for a VERSION_NEUTRAL route', async () => {
      const res = await request(app.getHttpServer())
        .get('/excluded')
        .set(headers)
        .expect(200)
        .expect('excluded');
      expect(res.headers['x-middleware']).toBeUndefined();
    });
  });
});
