import { Controller, Get, Injectable, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestMiddleware, NestModule } from '@nestjs/common';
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

@Controller('abcd')
class AppController {
  @Get('file-name.json')
  getExactPath(): string[] {
    return this.recordController();
  }

  @Get('file_name.json')
  getDifferentHyphen(): string[] {
    return this.recordController();
  }

  @Get('file-nameXjson')
  getDifferentDot(): string[] {
    return this.recordController();
  }

  private recordController(): string[] {
    executionOrder.push('controller');
    return [...executionOrder];
  }
}

@Module({
  controllers: [AppController],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes('abcd/file-name.json');
  }
}

describe('Middleware route punctuation', () => {
  it('treats hyphens and dots as literal path characters', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const paths = [
        { path: '/abcd/file-name.json', expected: ['middleware', 'controller'] },
        { path: '/abcd/file_name.json', expected: ['controller'] },
        { path: '/abcd/file-nameXjson', expected: ['controller'] },
      ];

      for (const { path, expected } of paths) {
        executionOrder.length = 0;

        await request(app.getHttpServer()).get(path).expect(200).expect(expected);
      }
    } finally {
      await app.close();
    }
  });
});
