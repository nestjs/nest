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

@Controller('global-cats')
class GlobalCatsController {
  @Post()
  // 参数与方法上都不绑定管道，只能靠全局管道生效。
  create(@Body() dto: unknown): unknown {
    return dto;
  }
}

@Module({ controllers: [GlobalCatsController] })
class AppModule {}

describe('全局作用域管道：app.useGlobalPipes()', () => {
  it('传入合法的请求体数据时会被全局管道放行，返回 201 状态码和解析结果', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      app.useGlobalPipes(new ZodValidationPipe(createCatSchema));
      await app.init();

      await request(app.getHttpServer())
        .post('/global-cats')
        .send({ name: 'Milo', age: 3, breed: 'Maine Coon' })
        .expect(201)
        .expect({ name: 'Milo', age: 3, breed: 'Maine Coon' });
    } finally {
      await app.close();
    }
  });

  it('传入字段类型错误的请求体时会被全局管道拦截，返回 400 状态码和校验失败响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      app.useGlobalPipes(new ZodValidationPipe(createCatSchema));
      await app.init();

      await request(app.getHttpServer())
        .post('/global-cats')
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
