import { Controller, Get, Inject, Injectable, Module } from '@nestjs/common';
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
  // 依赖不从构造函数传入；测试应用是否能把服务赋给这个属性。
  @Inject(CatsService)
  private readonly catsService!: CatsService;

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

describe('依赖注入：基于属性的注入（@Inject）', () => {
  it('会将已注册的 Provider 实例注入到控制器的属性上，并在处理请求时正常使用', async () => {
    const app = await NestFactory.create(CatsModule);
    await app.init();

    // 收到服务返回的 Milo，说明控制器属性已被正确赋值。
    await request(app.getHttpServer()).get('/cats').expect(200).expect(['Milo']);
  });
});
