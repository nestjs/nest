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
import { plainToInstance } from 'class-transformer';
import { IsInt, IsString, validate } from 'class-validator';
import request from 'supertest';

class CreateCatDto {
  @IsString()
  name!: string;

  @IsInt()
  age!: number;

  @IsString()
  breed!: string;
}

// 官方 Class validator 示例管道
class ValidationPipe implements PipeTransform {
  async transform(value: unknown, { metatype }: ArgumentMetadata): Promise<unknown> {
    if (!metatype || !this.toValidate(metatype)) {
      return value;
    }

    const object = plainToInstance(metatype as new () => object, value as object);
    const errors = await validate(object);

    if (errors.length > 0) {
      throw new BadRequestException('Validation failed');
    }

    return value;
  }

  private toValidate(metatype: Function): boolean {
    const types: Function[] = [String, Boolean, Number, Array, Object];
    return !types.includes(metatype);
  }
}

@Controller('cats')
class CatsController {
  @Post()
  @UsePipes(new ValidationPipe())
  create(@Body() dto: CreateCatDto): CreateCatDto {
    return dto;
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('基于 class-validator 的 DTO 校验：自定义校验管道', () => {
  it('传入合法的请求体数据时校验通过，返回 201 状态码和原请求体数据', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/cats')
        .send({ name: 'Milo', age: 3, breed: 'Maine Coon' })
        .expect(201)
        .expect({ name: 'Milo', age: 3, breed: 'Maine Coon' });
    } finally {
      await app.close();
    }
  });

  it('请求体字段类型不符合 DTO 校验规则时，返回 400 状态码和 Validation failed 错误信息', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .post('/cats')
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
