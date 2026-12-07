import { Controller, Get, Module, Param, StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

// 内联 Standard Schema：只接受纯数字字符串。
const numericIdSchema = {
  '~standard': {
    version: 1,
    vendor: 'learning',
    validate(value: unknown) {
      if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        return { issues: [{ message: 'id must be numeric' }] };
      }

      return { value };
    },
  },
};

@Controller('items')
class ItemsController {
  @Get(':id')
  findOne(@Param('id', { schema: numericIdSchema, pipes: [StandardSchemaValidationPipe] }) id: string): { id: string } {
    return { id };
  }
}

@Module({ controllers: [ItemsController] })
class AppModule {}

describe('基于 Schema 的参数校验：Param schema', () => {
  it('传入合法数字字符串时通过校验，并返回对应的路由参数', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/items/7').expect(200).expect({ id: '7' });
    } finally {
      await app.close();
    }
  });

  it('传入非数字字符串时校验失败，返回 400 状态码和 issues 中的错误消息', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/items/abc')
        .expect(400)
        .expect({
          statusCode: 400,
          message: ['id must be numeric'],
          error: 'Bad Request',
        });
    } finally {
      await app.close();
    }
  });
});
