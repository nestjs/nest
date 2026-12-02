import { Controller, Get, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class ConfigService {
  readonly name = 'nest';
}

@Injectable()
class GreeterService {
  constructor(private readonly config: ConfigService) {}

  greet(): string {
    return `hello, ${this.config.name}`;
  }
}

@Controller('greeter')
class GreeterController {
  constructor(@Inject('GREETER') private readonly greeter: GreeterService) {}

  @Get()
  greet(): { message: string } {
    return { message: this.greeter.greet() };
  }
}

@Module({
  controllers: [GreeterController],
  providers: [ConfigService, { provide: 'GREETER', useClass: GreeterService }],
})
class AppModule {}

describe('useClass Provider', () => {
  it('按 useClass 类的构造依赖完成 DI 并以 provide token 注册', async () => {
    const app = await NestFactory.create(AppModule);

    try {
      await app.init();

      const response = await request(app.getHttpServer()).get('/greeter').expect(200);

      expect(response.body).toEqual({ message: 'hello, nest' });
    } finally {
      await app.close();
    }
  });
});
