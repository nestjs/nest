import {
  type HttpServer,
  type INestApplication,
  type NestApplicationOptions,
} from '@nestjs/common';
import type { AbstractHttpAdapter } from '@nestjs/core';
import {
  ExpressAdapter,
  type NestExpressApplication,
} from '@nestjs/platform-express';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import type { Http2Server } from 'node:http2';
import type { TestingModule } from '../testing-module.js';

interface CustomApplication extends INestApplication {
  customMethod(): void;
}

declare abstract class CustomAdapter extends AbstractHttpAdapter<
  unknown,
  unknown,
  unknown,
  CustomApplication
> {}

declare abstract class UntypedAdapter extends AbstractHttpAdapter {}

describe('TestingModule', () => {
  describe('createNestApplication() types', () => {
    it('should infer the application type from the HTTP adapter', () => {
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication(new NodeAdapter()),
      ).returns.toEqualTypeOf<NestNodeApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication(new ExpressAdapter()),
      ).returns.toEqualTypeOf<NestExpressApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication(new FastifyAdapter()),
      ).returns.toEqualTypeOf<NestFastifyApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication(
          new FastifyAdapter<Http2Server>({ http2: true }),
          { logger: false },
        ),
      ).returns.toEqualTypeOf<NestFastifyApplication<Http2Server>>();
      expectTypeOf((moduleRef: TestingModule, adapter: CustomAdapter) =>
        moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<CustomApplication>();
      expectTypeOf(
        (moduleRef: TestingModule, adapter: NodeAdapter | ExpressAdapter) =>
          moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<NestNodeApplication | NestExpressApplication>();
    });

    it('should preserve fallback and caller-supplied application types', () => {
      expectTypeOf((moduleRef: TestingModule) => {
        const adapter: AbstractHttpAdapter = new NodeAdapter();
        return moduleRef.createNestApplication(adapter);
      }).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule, adapter: HttpServer) =>
        moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule, adapter: UntypedAdapter) =>
        moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule, adapter: any) =>
        moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule, adapter: never) =>
        moduleRef.createNestApplication(adapter),
      ).returns.toEqualTypeOf<never>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication(),
      ).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication({ logger: false }),
      ).returns.toEqualTypeOf<INestApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication<CustomApplication>(new NodeAdapter()),
      ).returns.toEqualTypeOf<CustomApplication>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication<never>(new NodeAdapter()),
      ).returns.toEqualTypeOf<never>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication<any>(new NodeAdapter()),
      ).returns.toEqualTypeOf<any>();
      expectTypeOf((moduleRef: TestingModule) =>
        moduleRef.createNestApplication<CustomApplication>({ logger: false }),
      ).returns.toEqualTypeOf<CustomApplication>();
      expectTypeOf((moduleRef: TestingModule): CustomApplication =>
        moduleRef.createNestApplication(new NodeAdapter()),
      ).returns.toEqualTypeOf<CustomApplication>();

      const createWithContext = <T extends INestApplication>(
        moduleRef: TestingModule,
      ): T => moduleRef.createNestApplication(new NodeAdapter());
      expectTypeOf(
        createWithContext<CustomApplication>,
      ).returns.toEqualTypeOf<CustomApplication>();

      expectTypeOf<
        Parameters<TestingModule['createNestApplication']>
      >().toEqualTypeOf<[options?: NestApplicationOptions | undefined]>();
      expectTypeOf<
        ReturnType<TestingModule['createNestApplication']>
      >().toEqualTypeOf<INestApplication>();
    });
  });
});
