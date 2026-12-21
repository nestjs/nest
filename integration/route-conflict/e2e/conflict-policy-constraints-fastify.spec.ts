import { Controller, Get, Module } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
  RouteConstraints,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';

@Controller('items')
class PublicItemsController {
  @Get()
  list() {
    return 'public';
  }
}

@Controller('items')
class AdminItemsController {
  @RouteConstraints({ host: 'admin.example.com' })
  @Get()
  list() {
    return 'admin';
  }
}

@Module({ controllers: [PublicItemsController, AdminItemsController] })
class ConstraintsModule {}

describe('Route conflict policy with route constraints (Fastify)', () => {
  let app: NestFastifyApplication;

  afterEach(() => app.close());

  it.each(['warn', 'error'] as const)(
    'should register a route whose constraints differ (duplicate: %s)',
    async duplicate => {
      const moduleRef = await Test.createTestingModule({
        imports: [ConstraintsModule],
      }).compile();
      app = moduleRef.createNestApplication<NestFastifyApplication>(
        new FastifyAdapter(),
        { routeConflictPolicy: { duplicate }, logger: false },
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();

      const admin = await app.inject({
        method: 'GET',
        url: '/items',
        headers: { host: 'admin.example.com' },
      });
      const other = await app.inject({
        method: 'GET',
        url: '/items',
        headers: { host: 'www.example.com' },
      });
      expect(admin.body).toBe('admin');
      expect(other.body).toBe('public');
    },
  );
});
