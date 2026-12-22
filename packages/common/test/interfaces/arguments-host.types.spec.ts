import type {
  ArgumentsHost,
  ExecutionContext,
  HttpArgumentsHost,
  HttpTypesOf,
} from '@nestjs/common';
import type { AbstractHttpAdapter } from '@nestjs/core';
import type { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import type { ExpressAdapter } from '@nestjs/platform-express';
import type { FastifyAdapter } from '@nestjs/platform-fastify';
import type {
  NodeAdapter,
  NodeRequest,
  NodeResponse,
} from '@nestjs/platform-node';
import type { Request, Response } from 'express';
import type {
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RequestGenericInterface,
  RouteGenericInterface,
} from 'fastify';

type FastifyRawRequest = RawRequestDefaultExpression<RawServerDefault> & {
  originalUrl?: string;
};
type AdapterFastifyRequest = FastifyRequest<
  RequestGenericInterface,
  RawServerDefault,
  FastifyRawRequest
>;
type AdapterFastifyReply = FastifyReply<
  RouteGenericInterface,
  RawServerDefault,
  FastifyRawRequest,
  RawReplyDefaultExpression<RawServerDefault>
>;

describe('HTTP argument host types', () => {
  it('infers request and response types from one adapter', () => {
    expectTypeOf<HttpTypesOf<NodeAdapter>>().toEqualTypeOf<{
      request: NodeRequest;
      response: NodeResponse;
    }>();
    expectTypeOf<HttpTypesOf<ExpressAdapter>>().toEqualTypeOf<{
      request: Request;
      response: Response;
    }>();
    expectTypeOf<HttpTypesOf<FastifyAdapter>>().toEqualTypeOf<{
      request: AdapterFastifyRequest;
      response: AdapterFastifyReply;
    }>();

    const httpHost = {} as HttpArgumentsHost<NodeAdapter>;
    const argumentsHost = {} as ArgumentsHost<NodeAdapter>;
    const executionContext = {} as ExecutionContext<FastifyAdapter>;
    const concreteHost = {} as ExecutionContextHost<NodeAdapter>;
    expectTypeOf(() =>
      httpHost.getRequest(),
    ).returns.toEqualTypeOf<NodeRequest>();
    expectTypeOf(() =>
      argumentsHost.switchToHttp().getResponse(),
    ).returns.toEqualTypeOf<NodeResponse>();
    expectTypeOf(() =>
      executionContext.switchToHttp().getRequest(),
    ).returns.toEqualTypeOf<AdapterFastifyRequest>();
    expectTypeOf(() =>
      concreteHost.switchToHttp().getResponse(),
    ).returns.toEqualTypeOf<NodeResponse>();
  });

  it('preserves explicit accessor types and safe fallbacks', () => {
    const host = {} as ArgumentsHost<NodeAdapter>;
    const ambiguousHost = {} as ArgumentsHost<NodeAdapter | ExpressAdapter>;
    expectTypeOf(() =>
      host.switchToHttp().getRequest<{ overridden: true }>(),
    ).returns.toEqualTypeOf<{ overridden: true }>();
    expectTypeOf(() =>
      host.switchToHttp().getResponse<string>(),
    ).returns.toEqualTypeOf<string>();

    expectTypeOf(() =>
      (({}) as ArgumentsHost).switchToHttp().getRequest(),
    ).returns.toEqualTypeOf<any>();
    expectTypeOf(() =>
      ambiguousHost.switchToHttp().getRequest(),
    ).returns.toEqualTypeOf<any>();
    expectTypeOf(() =>
      ambiguousHost.switchToHttp().getResponse(),
    ).returns.toEqualTypeOf<any>();
    expectTypeOf<HttpTypesOf<any>>().toEqualTypeOf<{
      request: any;
      response: any;
    }>();
    expectTypeOf<HttpTypesOf<AbstractHttpAdapter>>().toEqualTypeOf<{
      request: any;
      response: any;
    }>();
    expectTypeOf<HttpTypesOf<NodeAdapter | ExpressAdapter>>().toEqualTypeOf<{
      request: any;
      response: any;
    }>();
  });
});
