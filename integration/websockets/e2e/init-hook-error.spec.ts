import { INestApplication } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';

const initError = new Error('afterInit failed');

@WebSocketGateway()
class FailingInitGateway implements OnGatewayInit {
  afterInit() {
    throw initError;
  }
}

describe('WebSocketGateway - init hook errors', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close().catch(() => {});
  });

  describe.each([
    ['socket.io', false],
    ['ws', true],
  ])('with the %s adapter', (_, useWsAdapter) => {
    it('should fail the initialization of the application', async () => {
      const testingModule = await Test.createTestingModule({
        providers: [FailingInitGateway],
      }).compile();
      app = testingModule.createNestApplication({ logger: false });
      if (useWsAdapter) {
        app.useWebSocketAdapter(new WsAdapter(app) as any);
      }

      await expect(app.init()).rejects.toBe(initError);
    });
  });
});
