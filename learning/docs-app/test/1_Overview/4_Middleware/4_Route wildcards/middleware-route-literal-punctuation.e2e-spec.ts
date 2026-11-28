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

describe('中间件路由标点符号：连字符与点号的字面量匹配', () => {
  it('会将路径中的连字符（-）和点号（.）当作普通字面字符精确匹配，不会把它们当成通配符或任意字符', async () => {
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
