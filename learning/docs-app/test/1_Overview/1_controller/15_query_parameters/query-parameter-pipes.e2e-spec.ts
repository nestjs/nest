import { Controller, Get, Module, Query } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

class ToNumberPipe {
  // 查询字符串由管道显式转成 number。
  transform(value: unknown): number {
    return Number(value);
  }
}

@Controller('query-pipes')
class QueryParameterPipesController {
  @Get('age')
  getAge(@Query('age', { pipes: [ToNumberPipe] }) age: number): { age: number; runtimeType: string } {
    return { age, runtimeType: typeof age };
  }
}

@Module({ controllers: [QueryParameterPipesController] })
class QueryParameterPipesModule {}

describe('查询参数管道：@Query({ pipes }) 转换参数类型', () => {
  it('会先通过 @Query 选项里的管道把数字查询参数转成 number 类型，再传给处理方法', async () => {
    const app = await NestFactory.create(QueryParameterPipesModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/query-pipes/age?age=2')
      .expect(200)
      .expect({ age: 2, runtimeType: 'number' });
  });
});
