import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class CatsService {
  findAll(): string[] {
    return ['Milo'];
  }
}

@Controller('cats')
class CatsController {
  // 控制器把请求处理委托给注入的服务。
  constructor(private readonly catsService: CatsService) {}

  @Get()
  findAll(): string[] {
    return this.catsService.findAll();
  }
}

@Module({
  controllers: [CatsController],
  providers: [CatsService],
})
class CatsModule {}

describe('依赖注入：Provider 注册与控制器构造函数注入', () => {
  it('会将模块 providers 中注册的 Service 实例注入到控制器的构造函数中，并在请求时正常调用', async () => {
    const app = await NestFactory.create(CatsModule);
    await app.init();

    // 用 HTTP 响应确认服务已注册、注入并被控制器调用。
    await request(app.getHttpServer()).get('/cats').expect(200).expect(['Milo']);
  });
});
