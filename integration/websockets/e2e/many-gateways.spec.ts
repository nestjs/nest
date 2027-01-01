import type { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { once } from 'events';
import type { AddressInfo } from 'net';
import { io } from 'socket.io-client';

// Each of them used to add a listener to the server and to every client, and
// Node.js warns about a leak from the 11th listener on
const GATEWAYS_COUNT = 11;

describe('WebSocketGateway (many gateways on one server)', () => {
  it('should call the hooks of each gateway without adding a listener for each', async () => {
    const calls: string[] = [];
    const gateways = Array.from({ length: GATEWAYS_COUNT }, (_, i) => {
      @WebSocketGateway()
      class Gateway {
        handleConnection() {
          calls.push(`connect ${i}`);
        }

        handleDisconnect() {
          calls.push(`disconnect ${i}`);
        }

        @SubscribeMessage(`ping ${i}`)
        ping() {
          return i;
        }
      }
      return Gateway as Type<unknown>;
    });
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => warnings.push(warning);
    process.on('warning', onWarning);

    const module = await Test.createTestingModule({
      providers: gateways,
    }).compile();
    const app = module.createNestApplication();
    try {
      await app.listen(0, '127.0.0.1');
      const { port } = app.getHttpServer().address() as AddressInfo;
      const socket = io(`http://127.0.0.1:${port}`, { forceNew: true });
      await once(socket as any, 'connect');

      const last = GATEWAYS_COUNT - 1;
      expect(await socket.emitWithAck(`ping ${last}`)).toBe(last);
      socket.disconnect();

      const indexes = [...Array(GATEWAYS_COUNT).keys()];
      await vi.waitFor(() =>
        expect(calls).toEqual([
          ...indexes.map(i => `connect ${i}`),
          ...indexes.map(i => `disconnect ${i}`),
        ]),
      );
      expect(warnings).toEqual([]);
    } finally {
      process.off('warning', onWarning);
      await app.close();
    }
  });
});
