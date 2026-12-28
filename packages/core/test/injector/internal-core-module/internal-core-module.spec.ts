import type { INestApplicationContext, Type } from '@nestjs/common';
import {
  ClassSerializerInterceptor,
  Module,
  StandardSchemaSerializerInterceptor,
} from '@nestjs/common';

describe('InternalCoreModule', () => {
  describe('when a minifier has renamed the classes', () => {
    let context: INestApplicationContext;
    let Reflector: Type;

    beforeEach(async () => {
      vi.resetModules();
      ({ Reflector } = await import('../../../services/index.js'));
      Object.defineProperty(Reflector, 'name', { value: 't' });
      const { NestFactory } = await import('../../../nest-factory.js');

      @Module({
        providers: [
          ClassSerializerInterceptor,
          StandardSchemaSerializerInterceptor,
        ],
      })
      class AppModule {}

      context = await NestFactory.createApplicationContext(AppModule, {
        logger: false,
        abortOnError: false,
      });
    });

    afterEach(async () => {
      await context?.close();
      vi.resetModules();
    });

    it.each([ClassSerializerInterceptor, StandardSchemaSerializerInterceptor])(
      'should inject the reflector into %o',
      interceptor => {
        expect(context.get(interceptor)['reflector']).toBe(
          context.get(Reflector),
        );
      },
    );
  });
});
