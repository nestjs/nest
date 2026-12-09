import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class DenyGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    return false;
  }
}

@Controller('class-guarded')
@UseGuards(DenyGuard)
class ClassGuardedController {
  @Get('a')
  a(): { route: string } {
    return { route: 'a' };
  }

  @Get('b')
  b(): { route: string } {
    return { route: 'b' };
  }
}

@Controller('open')
class OpenController {
  @Get()
  open(): { open: boolean } {
    return { open: true };
  }
}

@Module({ controllers: [ClassGuardedController, OpenController] })
class AppModule {}

describe('绑定守卫：Controller 类级别作用域', () => {
  it('控制器类上的守卫会拦截该控制器的所有路由返回 403，且不会影响其他控制器', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const server = app.getHttpServer();
      const forbiddenBody = {
        statusCode: 403,
        message: 'Forbidden resource',
        error: 'Forbidden',
      };

      await request(server).get('/class-guarded/a').expect(403).expect(forbiddenBody);
      await request(server).get('/class-guarded/b').expect(403).expect(forbiddenBody);
      await request(server).get('/open').expect(200).expect({ open: true });
    } finally {
      await app.close();
    }
  });
});
