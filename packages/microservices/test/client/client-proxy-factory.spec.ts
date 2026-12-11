import { join } from 'path';
import { ClientGrpcProxy } from '../../client/client-grpc.js';
import { ClientKafka } from '../../client/client-kafka.js';
import { ClientMqtt } from '../../client/client-mqtt.js';
import { ClientNats } from '../../client/client-nats.js';
import { ClientProxy } from '../../client/client-proxy.js';
import { ClientProxyFactory } from '../../client/client-proxy-factory.js';
import { ClientRedis } from '../../client/client-redis.js';
import { ClientRMQ } from '../../client/client-rmq.js';
import { ClientTCP } from '../../client/client-tcp.js';
import { CLIENT_CONFIGURATION_METADATA } from '../../constants.js';
import { Client } from '../../decorators/client.decorator.js';
import { Transport } from '../../enums/transport.enum.js';
import { RedisOptions } from '../../interfaces/index.js';
import { ClientsModule } from '../../module/clients.module.js';

describe('ClientProxyFactory', () => {
  describe('create', () => {
    it(`should create tcp client by default`, () => {
      const proxy = ClientProxyFactory.create({});
      expect(proxy instanceof ClientTCP).toBe(true);
    });

    it(`should create redis client`, () => {
      const proxy = ClientProxyFactory.create({ transport: Transport.REDIS });
      expect(proxy instanceof ClientRedis).toBe(true);
    });

    it(`should accept returnBuffers in redis client options`, async () => {
      const options: RedisOptions = {
        transport: Transport.REDIS,
        options: { returnBuffers: true },
      };
      const proxy = ClientProxyFactory.create(options);
      expect(proxy).toBeInstanceOf(ClientRedis);
      expect((proxy as ClientRedis).getClientOptions()?.returnBuffers).toBe(
        true,
      );

      const inlineProxy = ClientProxyFactory.create({
        transport: Transport.REDIS,
        options: { returnBuffers: true },
      });
      expect(inlineProxy).toBeInstanceOf(ClientRedis);
      expect(
        (inlineProxy as ClientRedis).getClientOptions()?.returnBuffers,
      ).toBe(true);

      class Consumer {
        @Client({
          transport: Transport.REDIS,
          options: { returnBuffers: true },
        })
        client!: ClientProxy;
      }
      expect(
        Reflect.getMetadata(
          CLIENT_CONFIGURATION_METADATA,
          Consumer.prototype,
          'client',
        ),
      ).toEqual({
        transport: Transport.REDIS,
        options: { returnBuffers: true },
      });

      const asyncModule = ClientsModule.registerAsync([
        {
          name: 'REDIS_SERVICE',
          useFactory: (): RedisOptions => ({
            transport: Transport.REDIS,
            options: { returnBuffers: true },
          }),
        },
      ]);
      const provider = asyncModule.providers?.[0] as {
        useFactory: () => Promise<ClientProxy>;
      };
      const asyncProxy = await provider.useFactory();
      expect(asyncProxy).toBeInstanceOf(ClientRedis);
      expect(
        (asyncProxy as ClientRedis).getClientOptions()?.returnBuffers,
      ).toBe(true);

      expectTypeOf<
        NonNullable<RedisOptions['options']>['returnBuffers']
      >().toEqualTypeOf<boolean | undefined>();
    });

    it(`should create nats client`, () => {
      const proxy = ClientProxyFactory.create({ transport: Transport.NATS });
      expect(proxy instanceof ClientNats).toBe(true);
    });

    it(`should create mqtt client`, () => {
      const proxy = ClientProxyFactory.create({ transport: Transport.MQTT });
      expect(proxy instanceof ClientMqtt).toBe(true);
    });

    it(`should create grpc client`, () => {
      const proxy = ClientProxyFactory.create({
        transport: Transport.GRPC,
        options: {
          protoPath: join(import.meta.dirname, './test.proto'),
          package: 'test',
        },
      });
      expect(proxy instanceof ClientGrpcProxy).toBe(true);
    });

    it(`should create rmq client`, () => {
      const proxy = ClientProxyFactory.create({ transport: Transport.RMQ });
      expect(proxy instanceof ClientRMQ).toBe(true);
    });

    it(`should create kafka client`, () => {
      const proxy = ClientProxyFactory.create({ transport: Transport.KAFKA });
      expect(proxy instanceof ClientKafka).toBe(true);
    });
  });
});
