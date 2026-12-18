import type { FastifyViewOptions as PluginOptions } from '@fastify/view';
import type { NestFastifyApplication } from '../../interfaces/index.js';

type ViewOptions = Exclude<
  Parameters<NestFastifyApplication['setViewEngine']>[0],
  string
>;

describe('FastifyViewOptions', () => {
  it('should name "asyncPropertyName" as @fastify/view, which reads it', () => {
    expectTypeOf<ViewOptions['asyncPropertyName']>().toEqualTypeOf<
      PluginOptions['asyncPropertyName']
    >();
  });

  it('should accept every engine of @fastify/view', () => {
    expectTypeOf<keyof PluginOptions['engine']>().toExtend<
      keyof ViewOptions['engine']
    >();
  });
});
