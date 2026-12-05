import type {
  CanActivate,
  ExceptionFilter,
  NestInterceptor,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';

declare const guardContext: Parameters<CanActivate['canActivate']>[0];
declare const interceptorContext: Parameters<NestInterceptor['intercept']>[0];
declare const filterHost: Parameters<ExceptionFilter['catch']>[1];

const guard = guardContext.switchToHttp();
const interceptor = interceptorContext.switchToHttp();
const filter = filterHost.switchToHttp();

expectTypeOf(guard.getRequest()).toBeAny();
expectTypeOf(guard.getResponse()).toBeAny();
expectTypeOf(interceptor.getRequest()).toBeAny();
expectTypeOf(interceptor.getResponse()).toBeAny();
expectTypeOf(filter.getRequest()).toBeAny();
expectTypeOf(filter.getResponse()).toBeAny();

expectTypeOf(guard.getNext()).toBeAny();
expectTypeOf(
  filter.getRequest<IncomingMessage>(),
).toEqualTypeOf<IncomingMessage>();
expectTypeOf(
  filter.getResponse<ServerResponse>(),
).toEqualTypeOf<ServerResponse>();
