import type { NextFunction, Request, Response } from 'express';
import type { RequestMethod } from '../../enums/request-method.enum.js';

export interface MiddlewareRouteInfo {
  path: string;
  method?: RequestMethod;
}

export interface NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void | Promise<void>;
}

export interface MiddlewareConfigProxy {
  exclude(...routes: Array<string | MiddlewareRouteInfo>): MiddlewareConfigProxy;
  forRoutes(...routes: Array<string | MiddlewareRouteInfo | Function>): MiddlewareConsumer;
}

export interface MiddlewareConsumer {
  apply(...middleware: Function[]): MiddlewareConfigProxy;
}

export interface NestModule {
  configure(consumer: MiddlewareConsumer): void | Promise<void>;
}
