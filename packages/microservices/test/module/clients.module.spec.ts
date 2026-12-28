import {
  DynamicModule,
  FactoryProvider,
  Injectable,
  ValueProvider,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClientProxy, ClientProxyFactory } from '../../client/index.js';
import { Transport } from '../../enums/index.js';
import { ClientOptions } from '../../interfaces/index.js';
import {
  ClientsModule,
  ClientsModuleOptionsFactory,
} from '../../module/index.js';

describe('ClientsModule', () => {
  let dynamicModule: DynamicModule;
  describe('register', () => {
    beforeEach(() => {
      dynamicModule = ClientsModule.register([
        {
          name: 'test',
          options: {},
        },
      ]);
    });
    it('should return an expected module ref', () => {
      expect(dynamicModule.module).toEqual(ClientsModule);
    });
    it('should return an expected providers array', () => {
      const provider = dynamicModule.providers!.find(
        p => 'useValue' in p && p.provide === 'test',
      ) as ValueProvider;
      expect(provider).not.toBeUndefined();
      expect(provider.useValue).toEqual(
        ClientsModule['assignOnAppShutdownHook'](ClientProxyFactory.create({})),
      );
    });
  });
  describe('registerAsync', () => {
    const useFactory = () => ({
      options: {},
    });
    const registerOption = {
      name: 'test',
      useFactory,
    };

    it('should return an expected module ref', () => {
      dynamicModule = ClientsModule.registerAsync([registerOption]);
      expect(dynamicModule.module).toEqual(ClientsModule);
    });

    describe('when useFactory', () => {
      it('should return an expected providers array with useFactory', () => {
        dynamicModule = ClientsModule.registerAsync([registerOption]);
        expect(dynamicModule.imports).toEqual([]);
        expect(dynamicModule.exports).toBe(dynamicModule.providers);
        expect(dynamicModule.providers).toHaveLength(1);

        const provider = dynamicModule.providers![0] as FactoryProvider;
        expect(provider.provide).toEqual('test');
        expect(provider.inject).toEqual([]);
        expect(provider.useFactory).toBeInstanceOf(Function);
      });
    });

    describe('when useClass', () => {
      it('should return an expected providers array with useClass', () => {
        @Injectable()
        class ClientOptionService implements ClientsModuleOptionsFactory {
          createClientOptions(): Promise<ClientOptions> | ClientOptions {
            return {
              transport: Transport.TCP,
              options: {},
            };
          }
        }
        const useClassOption = {
          name: 'classTest',
          useClass: ClientOptionService,
        };
        dynamicModule = ClientsModule.registerAsync([useClassOption]);
        expect(dynamicModule.imports).toEqual([]);
        expect(dynamicModule.providers).toHaveLength(2);

        const classTestProvider = dynamicModule
          .providers![0] as FactoryProvider;
        expect(classTestProvider.provide).toEqual('classTest');
        expect(classTestProvider.inject).toEqual([ClientOptionService]);
        expect(classTestProvider.useFactory).toBeInstanceOf(Function);
      });
      it('provider should call "createClientOptions"', async () => {
        const asyncOptions = {
          useClass: Object,
        };
        const dynamicModule = ClientsModule.registerAsync([
          asyncOptions as any,
        ]);
        const optionsFactory = {
          createClientOptions: vi.fn(),
        };
        try {
          await (dynamicModule.providers![0] as any).useFactory(optionsFactory);
        } catch (e) {
          void e;
        }
        expect(optionsFactory.createClientOptions).toHaveBeenCalled();
      });
    });

    describe('when useExisting', () => {
      it('should provide an options', () => {
        const asyncOptions = {
          useExisting: Object,
        };
        dynamicModule = ClientsModule.registerAsync([asyncOptions as any]);
        expect(dynamicModule.providers).toHaveLength(1);
        expect(dynamicModule.imports).toEqual([]);
        const classTestProvider = dynamicModule
          .providers![0] as FactoryProvider;
        expect(classTestProvider.useFactory).toBeInstanceOf(Function);
      });
    });
  });

  describe('when the application shuts down', () => {
    const calls: string[] = [];

    class CustomClient extends ClientProxy {
      async connect() {}
      async close() {
        calls.push('close');
      }
      async onApplicationShutdown(signal?: string) {
        calls.push(`hook ${signal}`);
      }
      unwrap<T>(): T {
        return undefined as T;
      }
      protected publish() {
        return () => {};
      }
      protected async dispatchEvent<T>(): Promise<T> {
        return undefined as T;
      }
    }

    class FailingClient extends CustomClient {
      async onApplicationShutdown() {
        calls.push('hook');
        throw new Error('hook failed');
      }
    }

    const shutDown = async (dynamicModule: DynamicModule) => {
      calls.length = 0;
      const moduleRef = await Test.createTestingModule({
        imports: [dynamicModule],
      }).compile();
      await moduleRef.init();
      await moduleRef.close('SIGTERM');
    };

    it('should call the hook of a custom client and close it', async () => {
      await shutDown(
        ClientsModule.register([{ name: 'test', customClass: CustomClient }]),
      );

      expect(calls).toEqual(['hook SIGTERM', 'close']);
    });

    it('should call the hook of a custom client registered asynchronously', async () => {
      await shutDown(
        ClientsModule.registerAsync([
          { name: 'test', useFactory: () => ({ customClass: CustomClient }) },
        ]),
      );

      expect(calls).toEqual(['hook SIGTERM', 'close']);
    });

    it('should close a custom client whose hook fails', async () => {
      await shutDown(
        ClientsModule.register([{ name: 'test', customClass: FailingClient }]),
      );

      expect(calls).toEqual(['hook', 'close']);
    });
  });
});
