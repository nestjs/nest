import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestApplication } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class UnregisteredCatsController {
  @Get()
  findAll(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({
  controllers: [],
})
class EmptyModule {}

describe('控制器注册：未注册到模块的控制器不会挂载路由', () => {
  let app: NestApplication;

  afterEach(async () => {
    await app.close();
  });

  it('没有注册进模块的控制器，其路由不会被挂载，访问时会返回 404', async () => {
    app = await NestFactory.create(EmptyModule);
    await app.listen(0);

    await request(app.getHttpServer()).get('/cats').expect(404);
  });
});
