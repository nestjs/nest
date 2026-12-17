import type { FastifyStaticOptions as PluginOptions } from '@fastify/static';
import type { NestFastifyApplication } from '../../interfaces/index.js';

type StaticOptions = Parameters<NestFastifyApplication['useStaticAssets']>[0];

describe('FastifyStaticOptions', () => {
  it('should type "setHeaders" like @fastify/static, which calls it', () => {
    expectTypeOf<StaticOptions['setHeaders']>().toEqualTypeOf<
      PluginOptions['setHeaders']
    >();
  });
});
