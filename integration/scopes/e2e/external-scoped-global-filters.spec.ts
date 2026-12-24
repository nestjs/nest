import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  INestApplication,
  Inject,
  Injectable,
  Module,
  Scope,
  SetMetadata,
  Type,
} from '@nestjs/common';
import { ENTRY_PROVIDER_WATERMARK } from '@nestjs/common/internal';
import { APP_FILTER, ExternalContextCreator, REQUEST } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { listenOnLoopback } from '../../_support/listen-on-loopback.js';

@Catch()
@Injectable({ scope: Scope.REQUEST })
class HeaderFilter implements ExceptionFilter {
  constructor(
    @Inject(REQUEST)
    private readonly request: { headers?: Record<string, string> },
  ) {}

  catch(_exception: unknown, _host: ArgumentsHost) {
    return this.request.headers?.['x-id'];
  }
}

@Injectable({ scope: Scope.REQUEST })
class RequestHeaders {
  constructor(
    @Inject(REQUEST)
    readonly request: { headers?: Record<string, string> },
  ) {}
}

@Catch()
@Injectable({ scope: Scope.TRANSIENT })
class TransientHeaderFilter implements ExceptionFilter {
  constructor(private readonly headers: RequestHeaders) {}

  catch() {
    return `transient:${this.headers.request.headers?.['x-id']}`;
  }
}

class PlainService {
  read(_request?: { headers?: Record<string, string> }) {
    throw new Error('boom');
  }
}

class SpecialError extends Error {}

@Catch(SpecialError)
@Injectable({ scope: Scope.TRANSIENT })
class StaticTransientFilter implements ExceptionFilter {
  // Field initializers run in the constructor, so the prototype has no token.
  private readonly token = 'built';

  catch() {
    return `transient:${this.token}`;
  }
}

@Catch(TypeError)
@Injectable({ scope: Scope.REQUEST })
class UnrelatedRequestFilter implements ExceptionFilter {
  catch() {
    return 'unrelated';
  }
}

class SpecialService {
  read(_request?: object) {
    throw new SpecialError('boom');
  }
}

@Injectable()
@SetMetadata(ENTRY_PROVIDER_WATERMARK, true)
class EntryProvider {
  read(_request?: { headers?: Record<string, string> }) {
    throw new Error('boom');
  }
}

const createModule = (
  controller: Type<unknown> | undefined,
  filter: Type<ExceptionFilter>,
  extra: Type<unknown>[] = [],
) => {
  @Module({
    controllers: controller ? [controller] : [],
    providers: [...extra, { provide: APP_FILTER, useClass: filter }],
  })
  class TestModule {}
  return TestModule;
};

describe('Request-scoped global filters of external handlers', () => {
  describe('external handler', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [createModule(undefined, HeaderFilter, [EntryProvider])],
      }).compile();
      app = moduleRef.createNestApplication();
      await listenOnLoopback(app);
    });

    afterAll(async () => {
      await app?.close();
    });

    const handlerFor = () => {
      // Built once, the way a static external handler is: no context id.
      // app.get() cannot return EntryProvider once the request-scoped filter
      // is attached to it.
      const instance = new EntryProvider();
      return app
        .get(ExternalContextCreator)
        .create(instance, instance.read, 'read');
    };

    it('should read the request the handler was called with', async () => {
      const handler = handlerFor();

      await expect(handler({ headers: { 'x-id': 'a' } })).resolves.toBe('a');
      await expect(handler({ headers: { 'x-id': 'b' } })).resolves.toBe('b');
    });

    it('should keep the default filter when the call has no request', async () => {
      const handler = handlerFor();

      await expect(handler()).rejects.toThrow('boom');
    });

    it('should keep the error when the request cannot be extended', async () => {
      const handler = handlerFor();

      await expect(
        handler(Object.freeze({ headers: { 'x-id': 'a' } })),
      ).rejects.toThrow('boom');
    });

    it('should keep the default filter for a websocket host', async () => {
      // Argument 0 of a websocket host is the client socket, which outlives
      // the call, so it must not carry the context id of one failure.
      const instance = new EntryProvider();
      const handler = app
        .get(ExternalContextCreator)
        .create(
          instance,
          instance.read,
          'read',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          'ws',
        );
      const socket = { headers: { 'x-id': 'a' } };

      await expect(handler(socket)).rejects.toThrow('boom');
      expect(Object.getOwnPropertySymbols(socket)).toEqual([]);
    });
  });

  describe('external handler with a transient filter on a request-scoped provider', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          createModule(undefined, TransientHeaderFilter, [
            EntryProvider,
            RequestHeaders,
          ]),
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      await listenOnLoopback(app);
    });

    afterAll(async () => {
      await app?.close();
    });

    it('should run the transient filter for a handler with no host', async () => {
      const instance = new PlainService();
      const handler = app
        .get(ExternalContextCreator)
        .create(instance, instance.read, 'read');

      await expect(handler({ headers: { 'x-id': 'c' } })).resolves.toBe(
        'transient:c',
      );
    });

    it('should run the transient filter built for that call', async () => {
      const instance = new EntryProvider();
      const handler = app
        .get(ExternalContextCreator)
        .create(instance, instance.read, 'read');

      await expect(handler({ headers: { 'x-id': 'a' } })).resolves.toBe(
        'transient:a',
      );
      await expect(handler({ headers: { 'x-id': 'b' } })).resolves.toBe(
        'transient:b',
      );
    });
  });

  describe('external handler with a static transient filter next to a request-scoped one', () => {
    let app: INestApplication;

    beforeAll(async () => {
      @Module({
        providers: [
          { provide: APP_FILTER, useClass: UnrelatedRequestFilter },
          { provide: APP_FILTER, useClass: StaticTransientFilter },
        ],
      })
      class MixedFiltersModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [MixedFiltersModule],
      }).compile();
      app = moduleRef.createNestApplication();
      await listenOnLoopback(app);
    });

    afterAll(async () => {
      await app?.close();
    });

    it('should run the instance built for the call when there is no host', async () => {
      const instance = new SpecialService();
      const handler = app
        .get(ExternalContextCreator)
        .create(instance, instance.read, 'read');

      await expect(handler({ headers: {} })).resolves.toBe('transient:built');
    });
  });
});
