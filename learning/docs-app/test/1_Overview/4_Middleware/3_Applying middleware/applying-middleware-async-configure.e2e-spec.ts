import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

const executionOrder: string[] = [];

@Injectable()
class LoggerMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    executionOrder.push('middleware');
    next();
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): string[] {
    executionOrder.push('controller');
    return executionOrder;
  }
}

const configureStarted = (() => {
  let signalStarted!: () => void;
  const promise = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  return { promise, signalStarted };
})();

let releaseConfigure!: () => void;
const configureGate = new Promise<void>((resolve) => {
  releaseConfigure = resolve;
});

@Module({
  controllers: [CatsController],
})
class AppModule {
  async configure(consumer: MiddlewareConsumer): Promise<void> {
    configureStarted.signalStarted();
    await configureGate;
    consumer.apply(LoggerMiddleware).forRoutes('cats');
  }
}

describe('Asynchronous middleware configuration', () => {
  it('waits for async configure before completing app creation', async () => {
    executionOrder.length = 0;
    const appPromise = NestFactory.create(AppModule);
    let appCreationFinished = false;

    void appPromise.then(() => {
      appCreationFinished = true;
    });

    try {
      await configureStarted.promise;
      await Promise.resolve();

      expect(appCreationFinished).toBe(false);

      releaseConfigure();
      const app = await appPromise;

      try {
        await app.init();

        await request(app.getHttpServer()).get('/cats').expect(200).expect(['middleware', 'controller']);
      } finally {
        await app.close();
      }
    } finally {
      releaseConfigure();
    }
  });
});
