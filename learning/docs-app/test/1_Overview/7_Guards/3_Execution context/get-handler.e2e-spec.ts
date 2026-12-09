import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module, Req, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

interface HandlerProbeRequest {
  handlerName?: string;
}

@Injectable()
class HandlerNameGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // 直接读取当前路由处理器，并把方法名挂到 request 上供后续断言。
    context.switchToHttp().getRequest<HandlerProbeRequest>().handlerName = context.getHandler().name;
    return true;
  }
}

@Controller('guards')
class GuardsController {
  @Get('handler')
  @UseGuards(HandlerNameGuard)
  probe(@Req() req: HandlerProbeRequest): { handlerName?: string } {
    return { handlerName: req.handlerName };
  }
}

@Module({ controllers: [GuardsController] })
class AppModule {}

describe('执行上下文 ExecutionContext：通过 getHandler() 获取当前路由处理器', () => {
  it('守卫调用 context.getHandler().name 时，能拿到当前路由方法名 probe 并返回 200', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/guards/handler').expect(200).expect({ handlerName: 'probe' });
    } finally {
      await app.close();
    }
  });
});
