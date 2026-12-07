import { Controller, Get, Module, Param, ParseIntPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get(':id')
  findOne(@Param('id', { pipes: [ParseIntPipe] }) id: number): { id: number; type: string } {
    // 回显类型，确认管道把字符串转换成了 number。
    return { id, type: typeof id };
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Built-in pipes：ParseIntPipe', () => {
  it('数字字符串转换为 number 后交给处理器', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats/3').expect(200).expect({ id: 3, type: 'number' });
    } finally {
      await app.close();
    }
  });

  it('非数字字符串返回 400，且不执行处理器', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats/abc').expect(400).expect({
        statusCode: 400,
        message: 'Validation failed (numeric string is expected)',
        error: 'Bad Request',
      });
    } finally {
      await app.close();
    }
  });
});
