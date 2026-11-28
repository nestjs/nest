import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

class CreateCatDto {
  name!: string;
  age!: number;
  breed!: string;
}

class MetatypePipe {
  // 把管道收到的类型名称放进响应，以验证运行时元数据是否传到管道。
  transform(value: unknown, metadata: { metatype?: unknown }): unknown {
    return {
      body: value,
      metatypeName: typeof metadata.metatype === 'function' ? metadata.metatype.name : null,
    };
  }
}

@Controller('request-payloads')
class RequestPayloadsPipeController {
  @Post()
  create(@Body({ pipes: [MetatypePipe] }) body: CreateCatDto): unknown {
    return body;
  }
}

@Module({ controllers: [RequestPayloadsPipeController] })
class RequestPayloadsPipeModule {}

describe('请求载荷：管道接收 DTO 元类型（metadata.metatype）', () => {
  it('处理 @Body 参数时，会把 DTO 类的构造函数通过 metadata.metatype 传给管道', async () => {
    const app = await NestFactory.create(RequestPayloadsPipeModule);
    await app.init();

    await request(app.getHttpServer())
      .post('/request-payloads')
      .send({ name: 'Milo', age: 3, breed: 'tabby' })
      .expect(201)
      .expect({
        body: { name: 'Milo', age: 3, breed: 'tabby' },
        metatypeName: 'CreateCatDto',
      });
  });
});
