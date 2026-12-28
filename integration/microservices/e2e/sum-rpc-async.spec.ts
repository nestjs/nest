import {
  Controller,
  INestMicroservice,
  Injectable,
  Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  AsyncOptions,
  ClientTCP,
  MessagePattern,
  MicroserviceOptions,
  Payload,
  TcpOptions,
  Transport,
} from '@nestjs/microservices';
import * as net from 'net';

@Injectable()
class RpcOptionsProvider {
  getOptions(): TcpOptions {
    return {
      transport: Transport.TCP,
      options: {
        port: 0,
        host: '127.0.0.1',
      },
    };
  }
}

@Controller()
class RpcController {
  @MessagePattern({ cmd: 'sum' })
  sumPayload(@Payload() payload: number[]) {
    return payload.reduce((a, b) => a + b, 0);
  }
}

@Module({
  controllers: [RpcController],
  providers: [RpcOptionsProvider],
})
class RpcModule {}

describe('RPC Async transport', () => {
  let app: INestMicroservice;
  let client: ClientTCP;

  beforeEach(async () => {
    app = await NestFactory.createMicroservice<
      AsyncOptions<MicroserviceOptions>
    >(RpcModule, {
      logger: false,
      inject: [RpcOptionsProvider],
      useFactory: (optionsProvider: RpcOptionsProvider) =>
        optionsProvider.getOptions(),
    });

    await app.listen();
    const { port } = app.unwrap<net.Server>().address() as net.AddressInfo;
    client = new ClientTCP({ host: '127.0.0.1', port });
  });

  it(`/POST`, () =>
    new Promise<void>((resolve, reject) => {
      let retData = 0;
      client.send({ cmd: 'sum' }, [1, 2, 3, 4, 5]).subscribe({
        next: val => (retData += val),
        error: reject,
        complete: () => {
          expect(retData).toBe(15);
          resolve();
        },
      });
    }));

  afterEach(async () => {
    await client.close();
    await app.close();
  });
});
