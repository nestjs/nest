import type { NextFunction, Request, Response } from 'express';

export interface NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void;
}

export interface MiddlewareConfigProxy {
  forRoutes(...routes: string[]): void;
}

export interface MiddlewareConsumer {
  apply(...middleware: Function[]): MiddlewareConfigProxy;
}

export interface NestModule {
  configure(consumer: MiddlewareConsumer): void;
}
