import {
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Injectable,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class FilterService {
  readonly name = 'nest';
}

@Catch(HttpException)
class DiFilter implements ExceptionFilter {
  constructor(private readonly service: FilterService) {}

  catch(_exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    response.status(403).json({ handled: 'app-filter', name: this.service.name, path: req.url });
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll(): never {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@Module({
  controllers: [CatsController],
  providers: [FilterService, { provide: APP_FILTER, useClass: DiFilter }],
})
class AppModule {}

describe('Binding filters：APP_FILTER', () => {
  it('模块注册的 APP_FILTER 全局生效并可注入依赖', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/cats').expect(403);

      expect(response.body).toEqual({ handled: 'app-filter', name: 'nest', path: '/cats' });
    } finally {
      await app.close();
    }
  });
});
