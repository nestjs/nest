import { Controller, Get, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

interface ArgumentMetadataLike {
  type?: string;
  data?: string;
  metatype?: { name?: string };
  schema?: unknown;
}

// 原样返回参数，同时把元数据回显给处理器。
class MetadataPipe {
  transform(value: unknown, metadata: ArgumentMetadataLike): unknown {
    return {
      value,
      type: metadata.type,
      data: metadata.data,
      metatype: metadata.metatype?.name,
      hasSchema: metadata.schema !== undefined,
    };
  }
}

@Controller('meta')
class MetaController {
  @Get(':id')
  findOne(@Param('id', MetadataPipe) payload: number): unknown {
    return payload;
  }
}

@Module({ controllers: [MetaController] })
class AppModule {}

describe('自定义管道：ArgumentMetadata 参数元数据', () => {
  it('执行 transform 时会传入包含 type、data、metatype 与 schema 信息的元数据对象', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/meta/42').expect(200).expect({
        value: '42',
        type: 'param',
        data: 'id',
        metatype: 'Number',
        hasSchema: false,
      });
    } finally {
      await app.close();
    }
  });
});
