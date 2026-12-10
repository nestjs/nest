import type {
  CanActivate,
  ExceptionFilter,
  NestInterceptor,
} from '@nestjs/common';
import type { NodeRequest, NodeResponse } from '@nestjs/platform-node';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Module augmentation must be compiled separately from the no-registration case.
declare module '@nestjs/common' {
  interface HttpAdapterTypes {
    request: NodeRequest;
    response: NodeResponse;
  }
}

declare const guardContext: Parameters<CanActivate['canActivate']>[0];
declare const interceptorContext: Parameters<NestInterceptor['intercept']>[0];
declare const filterHost: Parameters<ExceptionFilter['catch']>[1];

const guard = guardContext.switchToHttp();
const interceptor = interceptorContext.switchToHttp();
const filter = filterHost.switchToHttp();

expectTypeOf(guard.getRequest()).toEqualTypeOf<NodeRequest>();
expectTypeOf(guard.getResponse()).toEqualTypeOf<NodeResponse>();
expectTypeOf(interceptor.getRequest()).toEqualTypeOf<NodeRequest>();
expectTypeOf(interceptor.getResponse()).toEqualTypeOf<NodeResponse>();
expectTypeOf(filter.getRequest()).toEqualTypeOf<NodeRequest>();
expectTypeOf(filter.getResponse()).toEqualTypeOf<NodeResponse>();

expectTypeOf(guard.getNext()).toBeAny();
expectTypeOf(
  filter.getRequest<IncomingMessage>(),
).toEqualTypeOf<IncomingMessage>();
expectTypeOf(
  filter.getResponse<ServerResponse>(),
).toEqualTypeOf<ServerResponse>();
