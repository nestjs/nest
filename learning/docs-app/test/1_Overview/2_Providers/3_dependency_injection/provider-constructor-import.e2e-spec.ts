import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class ConfigService {
  getValue(): string {
    return 'configured';
  }
}

@Module({
  providers: [ConfigService],
  exports: [ConfigService],
})
class ConfigModule {}

@Injectable()
class ConsumerService {
  constructor(private readonly configService: ConfigService) {}

  getValue(): string {
    return this.configService.getValue();
  }
}

@Controller('provider-import')
class ConsumerController {
  constructor(private readonly consumerService: ConsumerService) {}

  @Get()
  getValue(): string {
    return this.consumerService.getValue();
  }
}

@Module({
  imports: [ConfigModule],
  providers: [ConsumerService],
  controllers: [ConsumerController],
})
class ConsumerModule {}

@Module({
  imports: [ConsumerModule],
})
class RootModule {}

describe('Provider constructor injection from imported modules', () => {
  it('resolves a provider exported by an imported module', async () => {
    const app = await NestFactory.create(RootModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/provider-import').expect(200).expect('configured');
    } finally {
      await app.close();
    }
  });
});
