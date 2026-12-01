import {
  All,
  Controller,
  Get,
  Head,
  INestApplication,
  MiddlewareConsumer,
  Module,
  Post,
  Type,
} from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

@Controller('static')
class StaticController {
  @Get()
  get() {
    return 'get';
  }

  @All()
  all() {
    return 'all';
  }
}

@Controller('head')
class HeadController {
  @Get()
  get() {
    return 'get';
  }

  @Head()
  head() {}
}

@Controller('items')
class ItemsController {
  @Get(':id')
  findOne() {
    return 'one';
  }

  @Get('*')
  findAll() {
    return 'all';
  }
}

@Controller('methods')
class MethodsController {
  @Get()
  get() {
    return 'get';
  }

  @Post()
  post() {
    return 'post';
  }
}

describe.each([
  ['Express', () => undefined],
  ['Fastify', () => new FastifyAdapter()],
])(
  'Middleware - a request that matches several routes of forRoutes() (%s)',
  (name, createAdapter) => {
    let app: INestApplication;
    let runs = 0;

    const createApp = async (...controllers: Type<any>[]) => {
      @Module({ controllers })
      class TestModule {
        configure(consumer: MiddlewareConsumer) {
          consumer
            .apply((req, res, next) => {
              runs++;
              next();
            })
            .forRoutes(...controllers);
        }
      }

      app = (
        await Test.createTestingModule({ imports: [TestModule] }).compile()
      ).createNestApplication(createAdapter());
      await listenOnLoopback(app);
      runs = 0;
    };

    afterEach(async () => {
      await app.close();
    });

    it('should run the middleware once for a request that a ":id" and a wildcard route match', async () => {
      await createApp(ItemsController);
      await request(app.getHttpServer()).get('/items/files').expect(200);
      expect(runs).toBe(1);
    });

    it('should run the middleware for a route of another method on the same path', async () => {
      await createApp(MethodsController);
      await request(app.getHttpServer()).post('/methods').expect(201);
      expect(runs).toBe(1);
      await request(app.getHttpServer()).get('/methods').expect(200);
      expect(runs).toBe(2);
    });

    // Fastify does not register a GET route next to an ALL or a HEAD route of
    // the same path
    if (name === 'Express') {
      it('should run the middleware once for a GET route next to an ALL route', async () => {
        await createApp(StaticController);
        await request(app.getHttpServer()).get('/static').expect(200);
        expect(runs).toBe(1);
      });

      it('should run the middleware once for a HEAD request to a GET and a HEAD route', async () => {
        await createApp(HeadController);
        await request(app.getHttpServer()).head('/head').expect(200);
        expect(runs).toBe(1);
      });
    }
  },
);
