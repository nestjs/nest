import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class CatsService {
  // 记录框架创建的实例，用于和 Module 收到的实例比较。
  static instance: CatsService | undefined;

  constructor() {
    CatsService.instance = this;
  }
}

@Module({
  providers: [CatsService],
})
class CatsModule {
  // 记录 Module 构造函数实际收到的依赖。
  static injectedCatsService: CatsService | undefined;

  constructor(catsService: CatsService) {
    CatsModule.injectedCatsService = catsService;
  }
}

describe('依赖注入：Module 构造函数注入', () => {
  it('会将模块 providers 中创建的 Provider 实例注入到 Module 自身的构造函数中，且与原实例一致', async () => {
    CatsService.instance = undefined;
    CatsModule.injectedCatsService = undefined;

    const app = await NestFactory.create(CatsModule);

    try {
      await app.init();

      expect(CatsModule.injectedCatsService).toBeInstanceOf(CatsService);
      // 不只验证类型，还验证注入的是 providers 中创建的同一个实例。
      expect(CatsModule.injectedCatsService).toBe(CatsService.instance);
    } finally {
      await app.close();
    }
  });
});
