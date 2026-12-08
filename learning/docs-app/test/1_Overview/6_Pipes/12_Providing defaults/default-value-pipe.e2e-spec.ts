import { Controller, DefaultValuePipe, Get, Module, ParseBoolPipe, ParseIntPipe, Query } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('defaults')
class DefaultsController {
  @Get()
  // 同一参数上先补默认值，再由 Parse* 管道解析；缺省时不触发校验异常。
  findAll(
    @Query('activeOnly', new DefaultValuePipe(false), ParseBoolPipe) activeOnly: boolean,
    @Query('page', new DefaultValuePipe(0), ParseIntPipe) page: number,
  ): { activeOnly: boolean; page: number } {
    return { activeOnly, page };
  }
}

@Module({ controllers: [DefaultsController] })
class AppModule {}

describe('提供默认值：DefaultValuePipe 与解析管道组合', () => {
  it('缺少 query 参数时会先填入默认值，再经由后续 Parse* 管道完成类型转换', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/defaults').expect(200).expect({ activeOnly: false, page: 0 });
    } finally {
      await app.close();
    }
  });

  it('传入合法的 query 参数时，会按实际传入值进行转换并返回', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/defaults?activeOnly=true&page=2')
        .expect(200)
        .expect({ activeOnly: true, page: 2 });
    } finally {
      await app.close();
    }
  });

  it('传入非法的布尔字符串时不会回退到默认值，而是由 ParseBoolPipe 校验失败并返回 400', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/defaults?activeOnly=abc').expect(400).expect({
        statusCode: 400,
        message: 'Validation failed (boolean string is expected)',
        error: 'Bad Request',
      });
    } finally {
      await app.close();
    }
  });
});
