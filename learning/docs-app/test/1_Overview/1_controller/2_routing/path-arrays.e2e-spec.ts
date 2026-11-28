import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller(['cats', 'felines'])
class PathArraysFixtureController {
  // 用两个控制器前缀和两个方法路径，观察它们是否生成四种组合。
  @Get(['list', 'all'])
  findAll(): { matched: boolean } {
    return { matched: true };
  }
}

@Module({
  controllers: [PathArraysFixtureController],
})
class PathArraysFixtureModule {}

describe('路由：路径数组组合匹配', () => {
  // 四种路径组合都应命中同一个控制器方法。
  it('控制器前缀数组与方法路径数组会两两组合，4 条路径都能正常命中', async () => {
    const app = await NestFactory.create(PathArraysFixtureModule);
    // 路由在 init() 时才注册，请求前必须先初始化应用。
    await app.init();

    for (const path of ['/cats/list', '/cats/all', '/felines/list', '/felines/all']) {
      await request(app.getHttpServer()).get(path).expect(200).expect({ matched: true });
    }
  });
});
