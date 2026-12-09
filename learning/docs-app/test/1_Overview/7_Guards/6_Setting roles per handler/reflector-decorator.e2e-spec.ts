import { CanActivate, Controller, ExecutionContext, Get, Injectable, Module, Req, UseGuards } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import request from 'supertest';

const Roles = Reflector.createDecorator<string[]>();

interface RolesProbeRequest {
  roles?: string[] | null;
}

@Injectable()
class ReflectorRolesGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // 本步先验证 createDecorator + get；Reflector 构造注入留到 7 节。
    const roles = new Reflector().get(Roles, context.getHandler()) as string[] | undefined;
    context.switchToHttp().getRequest<RolesProbeRequest>().roles = roles ?? null;
    return true;
  }
}

@Controller('reflector-roles')
class ReflectorRolesController {
  @Get('admin-only')
  @Roles(['admin'])
  @UseGuards(ReflectorRolesGuard)
  adminOnly(@Req() req: RolesProbeRequest): { roles?: string[] | null } {
    return { roles: req.roles };
  }
}

@Module({ controllers: [ReflectorRolesController] })
class AppModule {}

describe('Setting roles per handler：Reflector.createDecorator', () => {
  it('createDecorator 生成的 Roles 能被 Reflector.get 读取', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      await request(app.getHttpServer())
        .get('/reflector-roles/admin-only')
        .expect(200)
        .expect({ roles: ['admin'] });
    } finally {
      await app.close();
    }
  });
});
