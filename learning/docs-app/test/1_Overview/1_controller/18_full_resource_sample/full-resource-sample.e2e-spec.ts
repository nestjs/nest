import { Body, Controller, Module, Param, Put } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class FullResourceSampleController {
  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() updateCatDto: { name: string; age: number },
  ): { id: string; updateCatDto: { name: string; age: number } } {
    return { id, updateCatDto };
  }
}

@Module({ controllers: [FullResourceSampleController] })
class FullResourceSampleModule {}

describe('完整资源更新示例：同时提取路径参数与请求体（@Param 与 @Body）', () => {
  it('发送 PUT 请求时，会将路径参数 id 和请求体数据一起注入更新方法', async () => {
    const app = await NestFactory.create(FullResourceSampleModule);
    await app.init();

    await request(app.getHttpServer())
      .put('/cats/42')
      .send({ name: 'Milo', age: 3 })
      .expect(200)
      .expect({
        id: '42',
        updateCatDto: { name: 'Milo', age: 3 },
      });
  });
});
