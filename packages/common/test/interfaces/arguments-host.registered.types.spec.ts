import type {
  ArgumentsHost,
  ExecutionContext,
  HttpTypesOf,
} from '@nestjs/common';
import type {
  NodeAdapter,
  NodeRequest,
  NodeResponse,
} from '@nestjs/platform-node';

declare const adapter: NodeAdapter;

declare module '@nestjs/common' {
  interface HttpAdapterTypes extends HttpTypesOf<typeof adapter> {}
}

describe('registered HTTP argument host types', () => {
  it('uses adapter-derived defaults throughout argument hosts', () => {
    expectTypeOf(() =>
      (({}) as ArgumentsHost).switchToHttp().getRequest(),
    ).returns.toEqualTypeOf<NodeRequest>();
    expectTypeOf(() =>
      (({}) as ExecutionContext).switchToHttp().getResponse(),
    ).returns.toEqualTypeOf<NodeResponse>();
  });

  it('keeps explicit accessor type arguments authoritative', () => {
    const context = {} as ExecutionContext;
    expectTypeOf(() =>
      context.switchToHttp().getRequest<{ overridden: true }>(),
    ).returns.toEqualTypeOf<{ overridden: true }>();
    expectTypeOf(() =>
      context.switchToHttp().getResponse<string>(),
    ).returns.toEqualTypeOf<string>();
  });
});
