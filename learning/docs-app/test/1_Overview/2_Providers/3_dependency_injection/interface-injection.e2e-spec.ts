import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

interface CatsServiceContract {
  findAll(): string[];
}

@Injectable()
class CatsService implements CatsServiceContract {
  findAll(): string[] {
    return ['Milo'];
  }
}

@Controller('cats')
class CatsController {
  // 这里用 interface 声明依赖，运行时不会保留这个类型。
  constructor(private readonly catsService: CatsServiceContract) {}

  @Get()
  findAll(): string[] {
    return this.catsService.findAll();
  }
}

@Module({
  controllers: [CatsController],
  // 模块登记的是实现该 interface 的具体 class。
  providers: [CatsService],
})
class CatsModule {}

describe('依赖注入：使用 interface 声明依赖时因缺少运行时注入令牌而失败', () => {
  it('构造函数依赖 interface 且未提供运行时令牌时，初始化会因查找 Object 失败而报错', async () => {
    const app = await NestFactory.create(CatsModule);

    // 初始化时，学习版会用运行时的 Object 类型查找 Provider，因而解析失败。
    await expect(app.init()).rejects.toThrow(
      'CatsController 依赖的 Object 未在 CatsModule 的 providers 或直接导入模块 exports 中注册',
    );
  });
});
