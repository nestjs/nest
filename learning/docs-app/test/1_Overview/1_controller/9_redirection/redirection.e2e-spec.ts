import { Controller, Get, Module, Redirect, Res } from '@nestjs/common';
import type { Response as ExpressResponse } from 'express';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import type { HttpRedirectResponse } from '@nestjs/common';

@Controller('cats')
class RedirectionController {
  @Get()
  @Redirect('https://nestjs.com', 301)
  findAll(): void {
    // 验证装饰器指定的地址和状态码用于重定向。
  }

  @Get('docs')
  @Redirect('https://docs.nestjs.com')
  getDocs(): void {
    // 验证省略状态码时使用默认值 302。
  }

  @Get('dynamic')
  @Redirect('https://nestjs.com', 301)
  getDynamicRedirect(): HttpRedirectResponse {
    // 返回值应覆盖装饰器上的地址和状态码。
    return {
      url: 'https://docs.nestjs.com/v5/',
      statusCode: 307,
    };
  }

  @Get('native-redirect')
  nativeRedirect(@Res() response: ExpressResponse): void {
    // 验证可以通过原生 Express Response 直接重定向。
    response.redirect(307, 'https://docs.nestjs.com/native');
  }
}

@Module({ controllers: [RedirectionController] })
class RedirectionModule {}

describe('路由：重定向（@Redirect 与原生 response.redirect）', () => {
  it('会按 @Redirect 指定的目标地址和状态码进行重定向', async () => {
    const app = await NestFactory.create(RedirectionModule);
    await app.init();

    await request(app.getHttpServer()).get('/cats').expect(301).expect('Location', 'https://nestjs.com');
  });

  it('@Redirect 未传状态码时，默认使用 302 跳转', async () => {
    const app = await NestFactory.create(RedirectionModule);
    await app.init();

    await request(app.getHttpServer()).get('/cats/docs').expect(302).expect('Location', 'https://docs.nestjs.com');
  });

  it('方法返回 { url, statusCode } 时，会覆盖 @Redirect 装饰器上的配置', async () => {
    const app = await NestFactory.create(RedirectionModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/cats/dynamic')
      .expect(307)
      .expect('Location', 'https://docs.nestjs.com/v5/');
  });

  it('也可以直接调用原生 response.redirect() 完成重定向', async () => {
    const app = await NestFactory.create(RedirectionModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/cats/native-redirect')
      .expect(307)
      .expect('Location', 'https://docs.nestjs.com/native');
  });
});
