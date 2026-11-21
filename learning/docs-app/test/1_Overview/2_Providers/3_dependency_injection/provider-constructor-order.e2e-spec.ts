import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Injectable()
class ConfigService {
  getValue(): string {
    return 'configured';
  }
}

@Injectable()
class ConsumerService {
  constructor(private readonly configService: ConfigService) {}

  getValue(): string {
    return this.configService.getValue();
  }
}

@Controller('provider-order')
class ConsumerController {
  constructor(private readonly consumerService: ConsumerService) {}

  @Get()
  getValue(): string {
    return this.consumerService.getValue();
  }
}

@Module({
  // 故意先注册依赖者，验证容器不会把数组顺序当成创建顺序。
  providers: [ConsumerService, ConfigService],
  controllers: [ConsumerController],
})
class ProviderOrderModule {}

describe('Provider constructor injection order', () => {
  it('resolves a provider dependency even when it is registered later', async () => {
    const app = await NestFactory.create(ProviderOrderModule);

    try {
      await app.init();

      await request(app.getHttpServer()).get('/provider-order').expect(200).expect('configured');
    } finally {
      await app.close();
    }
  });
});
