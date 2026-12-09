import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Module,
  Req,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

interface RolesProbeRequest {
  roles?: string[] | null;
}

@Injectable()
class RolesProbeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // 直接读取当前处理器上的角色元数据，再挂到 request 上供断言。
    const roles = Reflect.getMetadata('roles', context.getHandler()) as string[] | undefined;
    context.switchToHttp().getRequest<RolesProbeRequest>().roles = roles ?? null;
    return true;
  }
}

@Controller('roles')
class RolesController {
  @Get('admin-only')
  @SetMetadata('roles', ['admin'])
  @UseGuards(RolesProbeGuard)
  adminOnly(@Req() req: RolesProbeRequest): { roles?: string[] | null } {
    return { roles: req.roles };
  }

  @Get('public')
  @UseGuards(RolesProbeGuard)
  publicRoute(@Req() req: RolesProbeRequest): { roles?: string[] | null } {
    return { roles: req.roles };
  }
}

@Module({ controllers: [RolesController] })
class AppModule {}

describe('Setting roles per handler：SetMetadata 写入处理器元数据', () => {
  it('Guard 通过 ExecutionContext 读取当前处理器的角色元数据', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const server = app.getHttpServer();

      await request(server)
        .get('/roles/admin-only')
        .expect(200)
        .expect({ roles: ['admin'] });
      await request(server).get('/roles/public').expect(200).expect({ roles: null });
    } finally {
      await app.close();
    }
  });
});
