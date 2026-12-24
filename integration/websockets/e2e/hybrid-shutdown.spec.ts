import { Controller, Get } from '@nestjs/common';
import { CustomTransportStrategy, Server } from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { WebSocketGateway } from '@nestjs/websockets';

class NoopTransport extends Server implements CustomTransportStrategy {
  close = vi.fn();
  listen(callback: () => void) {
    callback();
  }
  on() {}
  unwrap<T>(): T {
    return null as T;
  }
}

@WebSocketGateway()
class AppGateway {}

describe('Hybrid application shutdown with a gateway', () => {
  it('should close the connected microservices while an HTTP request is still running', async () => {
    let requestStarted!: () => void;
    let finishRequest!: (body: string) => void;
    const started = new Promise<void>(resolve => (requestStarted = resolve));
    const body = new Promise<string>(resolve => (finishRequest = resolve));

    @Controller()
    class AppController {
      @Get()
      slow() {
        requestStarted();
        return body;
      }
    }

    const testingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppGateway],
    }).compile();
    const app = testingModule.createNestApplication();
    const strategy = new NoopTransport();
    app.connectMicroservice({ strategy });
    await app.startAllMicroservices();
    await app.listen(0, '127.0.0.1');

    const response = fetch(await app.getUrl());
    await started;
    const closed = app.close();

    try {
      await vi.waitFor(() => expect(strategy.close).toHaveBeenCalledOnce());
    } finally {
      finishRequest('done');
      await closed;
    }
    expect(await (await response).text()).toBe('done');
  });
});
