import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class DenyGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    return false;
  }
}

@Controller('alpha')
class AlphaController {
  @Get()
  alpha(): { ok: boolean } {
    return { ok: true };
  }
}

@Controller('beta')
class BetaController {
  @Get()
  beta(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ controllers: [AlphaController, BetaController] })
class AppModule {}

describe('绑定守卫：全局调用 app.useGlobalGuards()', () => {
  it('全局注册的守卫会对跨控制器的所有路由生效，访问 /alpha 和 /beta 时均返回 403', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      app.useGlobalGuards(new DenyGuard());
      await app.init();

      const server = app.getHttpServer();
      const forbiddenBody = {
        statusCode: 403,
        message: 'Forbidden resource',
        error: 'Forbidden',
      };

      await request(server).get('/alpha').expect(403).expect(forbiddenBody);
      await request(server).get('/beta').expect(403).expect(forbiddenBody);
    } finally {
      await app.close();
    }
  });
});
