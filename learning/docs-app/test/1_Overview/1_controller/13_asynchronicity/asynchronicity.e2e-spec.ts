import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Observable, of } from 'rxjs';
import request from 'supertest';

@Controller('async')
class AsynchronicityController {
  // Promise 用例验证 Nest 会等待处理器完成后再发送结果。
  @Get('promise')
  async findPromise(): Promise<{ value: string }> {
    return { value: 'resolved' };
  }

  // 多次发值后结束，用来验证响应取流完成前的最后一个值。
  @Get('observable')
  findObservable(): Observable<{ value: string }> {
    return of({ value: 'first' }, { value: 'last' });
  }
}

@Module({ controllers: [AsynchronicityController] })
class AsynchronicityModule {}

describe('异步响应：Promise 与 Observable 处理', () => {
  it('路由处理函数返回 Promise 时，会等它完成后再把结果返回给客户端', async () => {
    const app = await NestFactory.create(AsynchronicityModule);
    await app.init();

    await request(app.getHttpServer()).get('/async/promise').expect(200).expect({ value: 'resolved' });
  });

  it('路由处理函数返回 Observable 时，会在流结束后返回最后一个值', async () => {
    const app = await NestFactory.create(AsynchronicityModule);
    await app.init();

    await request(app.getHttpServer()).get('/async/observable').expect(200).expect({ value: 'last' });
  });
});
