import { Controller, Get, Module, Param, ParseIntPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  @Get(':id')
  // 官方写法：第二个参数直接传管道类，由框架实例化。
  findOne(@Param('id', ParseIntPipe) id: number): { id: number; type: string } {
    return { id, type: typeof id };
  }
}

@Module({ controllers: [CatsController] })
class AppModule {}

describe('Binding pipes：参数级绑定管道类', () => {
  it('@Param 第二个参数传管道类时执行转换', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/cats/3').expect(200).expect({ id: 3, type: 'number' });
    } finally {
      await app.close();
    }
  });

  it('转换失败返回 400', async () => {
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
