import { Controller, Get, HttpStatus, Module, Param, ParseIntPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get(':id')
  // 就地实例：通过 options 把失败状态码改成 406。
  findOne(@Param('id', new ParseIntPipe({ errorHttpStatusCode: HttpStatus.NOT_ACCEPTABLE })) id: number): {
    id: number;
    type: string;
  } {
    return { id, type: typeof id };
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('绑定管道：就地实例化 ParseIntPipe 并配置 options', () => {
  it('传入合法数字字符串时，会正常转换为 number 类型并返回 200', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats/3').expect(200).expect({ id: 3, type: 'number' });
    } finally {
      await app.close();
    }
  });

  it('传入非数字字符串时，errorHttpStatusCode 配置生效并返回 406 错误响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats/abc').expect(406).expect({
        statusCode: 406,
        message: 'Validation failed (numeric string is expected)',
        error: 'Not Acceptable',
      });
    } finally {
      await app.close();
    }
  });
});
