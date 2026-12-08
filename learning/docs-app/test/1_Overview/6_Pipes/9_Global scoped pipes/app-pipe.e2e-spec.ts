import {
  BadRequestException,
  Body,
  Controller,
  Module,
  Post,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { APP_PIPE, NestFactory } from '@nestjs/core';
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

// 无参构造，由 DI 实例化；schema 固定。
class GlobalZodPipe extends ZodValidationPipe {
  constructor() {
    super(createCatSchema);
  }
}

@Controller('app-pipe-cats')
class CatsController {
  @Post()
  create(@Body() dto: unknown): unknown {
    return dto;
  }
}

@Module({
  controllers: [CatsController],
  providers: [{ provide: APP_PIPE, useClass: GlobalZodPipe }],
})
class AppModule {}

describe('全局作用域管道：通过 APP_PIPE 令牌在模块中注册', () => {
  it('传入合法的请求体数据时会被 APP_PIPE 全局管道放行，返回 201 状态码和解析结果', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/app-pipe-cats')
        .send({ name: 'Milo', age: 3, breed: 'Maine Coon' })
        .expect(201)
        .expect({ name: 'Milo', age: 3, breed: 'Maine Coon' });
    } finally {
      await app.close();
    }
  });

  it('传入字段类型错误的请求体时会被 APP_PIPE 全局管道拦截，返回 400 状态码和校验失败响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/app-pipe-cats')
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
