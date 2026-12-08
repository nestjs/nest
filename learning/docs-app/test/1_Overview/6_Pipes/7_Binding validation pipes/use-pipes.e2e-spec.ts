import {
  BadRequestException,
  Body,
  Controller,
  Module,
  Post,
  UsePipes,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { z, type ZodType } from 'zod';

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
  // 方法级绑定：@Body() 不需要再单独绑定管道。
  @UsePipes(new ZodValidationPipe(createCatSchema))
  create(@Body() dto: unknown): unknown {
    return dto;
  }
}

@Module({ controllers: [ZodCatsController] })
class AppModule {}

describe('Binding validation pipes：方法级 @UsePipes', () => {
  it('合法 body 通过方法级管道校验', async () => {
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

  it('非法 body 被方法级管道拦截并返回 400', async () => {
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
