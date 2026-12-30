import {
  type CallHandler,
  Controller,
  type INestMicroservice,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import {
  ClientTCP,
  EventPattern,
  MessagePattern,
  type MicroserviceOptions,
  RpcException,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { firstValueFrom, lastValueFrom, map, of, toArray } from 'rxjs';

const PORT = 5019;

class AsyncMapInterceptor implements NestInterceptor {
  intercept(_: unknown, next: CallHandler<number>) {
    return next.handle().pipe(
      map(async id => {
        await new Promise(resolve => setTimeout(resolve, 20 / id));
        if (id === 3) {
          throw new RpcException('Order 3 not found');
        }
        return { id };
      }),
    );
  }
}

@Controller()
@UseInterceptors(AsyncMapInterceptor)
class OrdersController {
  @MessagePattern('order')
  findOne(id: number) {
    return id;
  }

  @MessagePattern('orders')
  findMany(ids: number[]) {
    return of(...ids);
  }

  @EventPattern('order-created')
  onCreated(id: number) {
    return id;
  }
}

describe('TCP transport (interceptor that maps to an async function)', () => {
  let app: INestMicroservice;
  let client: ClientTCP;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OrdersController],
    }).compile();

    app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { port: PORT },
    });
    app.useLogger(false);
    await app.listen();
    client = new ClientTCP({ port: PORT });
  });

  afterAll(async () => {
    client.close();
    await app.close();
  });

  it('should send the resolved value of a single reply', async () => {
    await expect(firstValueFrom(client.send('order', 1))).resolves.toEqual({
      id: 1,
    });
  });

  it('should send the resolved values of a stream in order', async () => {
    await expect(
      lastValueFrom(client.send('orders', [1, 2, 4]).pipe(toArray())),
    ).resolves.toEqual([{ id: 1 }, { id: 2 }, { id: 4 }]);
  });

  it('should send the exception an async function rejects with', async () => {
    await expect(firstValueFrom(client.send('order', 3))).rejects.toMatchObject(
      { message: 'Order 3 not found' },
    );
  });

  it('should keep running when an event handler rejects', async () => {
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      await lastValueFrom(client.emit('order-created', 3), {
        defaultValue: undefined,
      });
      await expect(firstValueFrom(client.send('order', 1))).resolves.toEqual({
        id: 1,
      });
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
