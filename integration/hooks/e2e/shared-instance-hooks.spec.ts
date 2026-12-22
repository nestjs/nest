import {
  BeforeApplicationShutdown,
  Injectable,
  Module,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

@Injectable()
class SharedService
  implements
    OnModuleInit,
    OnApplicationBootstrap,
    OnModuleDestroy,
    BeforeApplicationShutdown,
    OnApplicationShutdown
{
  onModuleInit = vi.fn();
  onApplicationBootstrap = vi.fn();
  onModuleDestroy = vi.fn();
  beforeApplicationShutdown = vi.fn();
  onApplicationShutdown = vi.fn();
}

@Module({
  providers: [SharedService],
  exports: [SharedService],
})
class SharedModule {}

@Module({
  imports: [SharedModule],
  providers: [
    {
      provide: 'SHARED_ALIAS',
      useFactory: (sharedService: SharedService) => sharedService,
      inject: [SharedService],
    },
  ],
})
class ConsumerModule {}

describe('Lifecycle hooks of a shared instance', () => {
  it('should call each hook once when a factory returns a provider of an imported module', async () => {
    const module = await Test.createTestingModule({
      imports: [ConsumerModule],
    }).compile();

    const app = module.createNestApplication();
    await app.init();
    await app.close();

    const sharedService = module.get(SharedService, { strict: false });
    expect(module.get('SHARED_ALIAS', { strict: false })).toBe(sharedService);
    expect(sharedService.onModuleInit).toHaveBeenCalledTimes(1);
    expect(sharedService.onApplicationBootstrap).toHaveBeenCalledTimes(1);
    expect(sharedService.onModuleDestroy).toHaveBeenCalledTimes(1);
    expect(sharedService.beforeApplicationShutdown).toHaveBeenCalledTimes(1);
    expect(sharedService.onApplicationShutdown).toHaveBeenCalledTimes(1);
  });
});
