import type { FastifyStaticOptions as PluginOptions } from '@fastify/static';
import type { NestFastifyApplication } from '../../interfaces/index.js';

type StaticOptions = Parameters<NestFastifyApplication['useStaticAssets']>[0];

describe('FastifyStaticOptions', () => {
  it('should type "setHeaders" like @fastify/static, which calls it', () => {
    expectTypeOf<StaticOptions['setHeaders']>().toEqualTypeOf<
      PluginOptions['setHeaders']
    >();
  });

  it('should type the options @fastify/static reads like the plugin', () => {
    type Options =
      'contentType' | 'globIgnore' | 'logLevel' | 'onFile' | 'suppressWarning';
    expectTypeOf<Pick<StaticOptions, Options>>().toEqualTypeOf<
      Pick<PluginOptions, Options>
    >();
  });

  it('should accept a directory list without "names", as @fastify/static does', () => {
    expectTypeOf<PluginOptions['list']>().toExtend<StaticOptions['list']>();
  });
});
