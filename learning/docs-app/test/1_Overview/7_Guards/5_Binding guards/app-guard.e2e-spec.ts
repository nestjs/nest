import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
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

@Module({
  controllers: [AlphaController, BetaController],
  providers: [{ provide: APP_GUARD, useClass: DenyGuard }],
})
class AppModule {}

describe('Binding guards：模块内 APP_GUARD 注册', () => {
  it('APP_GUARD useClass 对跨 Controller 的路由全局生效', async () => {
    const app = await NestFactory.create(AppModule);

    try {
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
