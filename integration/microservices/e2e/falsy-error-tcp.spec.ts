import { Catch, Controller, Module, UseFilters } from '@nestjs/common';
import {
  ClientTCP,
  MessagePattern,
  MicroserviceOptions,
  RpcExceptionFilter,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import * as net from 'net';
import { firstValueFrom, throwError, timeout } from 'rxjs';

@Catch()
class FalsyErrorFilter implements RpcExceptionFilter {
  catch(exception: { value: unknown }) {
    return throwError(() => exception.value);
  }
}

@Controller()
@UseFilters(FalsyErrorFilter)
class Svc {
  @MessagePattern('fail')
  fail(value: unknown) {
    throw { value };
  }
}

@Module({ controllers: [Svc] })
class AppModule {}

describe('Falsy RPC error (TCP)', () => {
  let app: Awaited<ReturnType<typeof createApp>>;
  let client: ClientTCP;

  async function createApp() {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      logger: false,
    });
    await app.listen();
    return app;
  }

  beforeAll(async () => {
    app = await createApp();
    const { port } = app.unwrap<net.Server>().address() as net.AddressInfo;
    client = new ClientTCP({ host: '127.0.0.1', port });
    await client.connect();
  });

  afterAll(async () => {
    await client.close();
    await app.close();
  });

  [0, '', false].forEach(value => {
    it(`rejects with ${JSON.stringify(value)}`, async () => {
      await expect(
        firstValueFrom(client.send('fail', value).pipe(timeout(1000))),
      ).rejects.toBe(value);
    });
  });
});
