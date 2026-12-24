import type { NestFactory } from '@nestjs/core';
import type { Request, Response } from 'express';
import { ExpressAdapter, type NestExpressApplication } from '../../index.js';

class AppModule {}

describe('NestExpressApplication getHttpAdapter() types', () => {
  it('should give route handlers the express request and response', () => {
    const checkApp = (app: NestExpressApplication) => {
      app.getHttpAdapter().get('/health', (req, res) => {
        expectTypeOf(req).toEqualTypeOf<Request>();
        expectTypeOf(res).toEqualTypeOf<Response>();
        res.status(200).send(req.url);
      });
    };

    const checkInferred = async (factory: typeof NestFactory) => {
      const app = await factory.create(AppModule, new ExpressAdapter());
      app.getHttpAdapter().get('/health', (req, res) => res.send(req.ip));
    };

    expectTypeOf(checkApp).toBeFunction();
    expectTypeOf(checkInferred).toBeFunction();
  });

  it('should keep accepting handlers typed for the express namespace or any', () => {
    const checkApp = (app: NestExpressApplication) => {
      app
        .getHttpAdapter()
        .get('/user', (req: Express.Request, res: Express.Response) => [
          req,
          res,
        ]);
      app.getHttpAdapter().post('/any', (req: any, res: any) => res.end());
      app.getHttpAdapter().reply({} as Response, 'body', 200);
    };

    expectTypeOf(checkApp).toBeFunction();
  });
});
