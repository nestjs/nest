import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class AllowGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return true;
  }
}

@Injectable()
class DenyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return false;
  }
}

@Controller('guards')
class GuardsController {
  @Get('allowed')
  @UseGuards(AllowGuard)
  allowed(): { allowed: boolean } {
    return { allowed: true };
  }

  @Get('denied')
  @UseGuards(DenyGuard)
  denied(): { allowed: boolean } {
    return { allowed: true };
  }
}

@Module({ controllers: [GuardsController] })
class AppModule {}

describe('Authorization guard：canActivate 返回值决定是否放行', () => {
  it('canActivate 返回 true 时请求顺利放行，进入路由处理器并返回 200', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/guards/allowed').expect(200).expect({ allowed: true });
    } finally {
      await app.close();
    }
  });

  it('canActivate 返回 false 时请求被拦截，返回默认 403 禁止访问响应', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/guards/denied').expect(403).expect({
        statusCode: 403,
        message: 'Forbidden resource',
        error: 'Forbidden',
      });
    } finally {
      await app.close();
    }
  });
});
