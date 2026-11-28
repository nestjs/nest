import { Controller, Get, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class CatsDataService {
  findAll(): string[] {
    return ['Milo'];
  }
}

@Injectable()
class CatsService {
  // 测试容器是否把 CatsDataService 实例赋给这个 Provider 属性。
  @Inject(CatsDataService)
  private readonly catsDataService!: CatsDataService;

  findAll(): string[] {
    return this.catsDataService.findAll();
  }
}

@Controller('cats')
class CatsController {
  constructor(private readonly catsService: CatsService) {}

  @Get()
  findAll(): string[] {
    return this.catsService.findAll();
  }
}

@Module({
  controllers: [CatsController],
  providers: [CatsDataService, CatsService],
})
class CatsModule {}

describe('依赖注入：Provider 之间的属性注入（@Inject）', () => {
  it('会将另一个已注册 Provider 的实例注入到目标 Provider 的属性上，并正常调用其方法', async () => {
    const app = await NestFactory.create(CatsModule);
    await app.init();

    // 得到 Milo，表示 CatsService 的属性依赖已成功注入。
    await request(app.getHttpServer()).get('/cats').expect(200).expect(['Milo']);
  });
});
