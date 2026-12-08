import {
  BadRequestException,
  Body,
  Controller,
  Module,
  Post,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { z, type ZodType } from 'zod';

// 官方 Object schema validation 示例：构造器接收 schema，parse 失败抛 BadRequestException。
class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}

  transform(value: unknown, _metadata: ArgumentMetadata): unknown {
    try {
      return this.schema.parse(value);
    } catch {
      throw new BadRequestException('Validation failed');
    }
  }
}

const createCatSchema = z.object({
  name: z.string(),
  age: z.number(),
  breed: z.string(),
});

@Controller('zod-cats')
class ZodCatsController {
  @Post()
  create(@Body(new ZodValidationPipe(createCatSchema)) dto: unknown): unknown {
    return dto;
  }
}

@Module({ controllers: [ZodCatsController] })
class AppModule {}

describe('基于对象 Schema 校验：Zod 自定义校验管道', () => {
  it('传入合法的请求体数据时校验通过，返回 201 状态码和解析后的对象', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/zod-cats')
        .send({ name: 'Milo', age: 3, breed: 'Maine Coon' })
        .expect(201)
        .expect({ name: 'Milo', age: 3, breed: 'Maine Coon' });
    } finally {
      await app.close();
    }
  });

  it('请求体字段类型不匹配时校验失败，返回 400 状态码和 Validation failed 错误信息', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/zod-cats')
        .send({ name: 'Milo', age: '3', breed: 'Maine Coon' })
        .expect(400)
        .expect({
          statusCode: 400,
          message: 'Validation failed',
          error: 'Bad Request',
        });
    } finally {
      await app.close();
    }
  });
});
