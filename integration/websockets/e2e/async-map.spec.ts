import { type INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { io } from 'socket.io-client';
import WebSocket from 'ws';
import { AsyncMapGateway } from '../src/async-map.gateway.js';

type OnReply = (event: string, data: unknown) => void;

const connectSocketIo = async (onReply: OnReply) => {
  const socket = io('http://localhost:8080');
  socket.onAny(onReply);
  await new Promise<void>(resolve => socket.on('connect', resolve));
  return {
    push: (values: number[]) => socket.emit('push', values),
    close: () => socket.close(),
  };
};

const connectWs = async (onReply: OnReply) => {
  const socket = new WebSocket('ws://localhost:8080');
  socket.on('message', message => {
    const { event, data } = JSON.parse(message.toString());
    onReply(event, data);
  });
  await new Promise<void>(resolve => socket.on('open', resolve));
  return {
    push: (values: number[]) =>
      socket.send(JSON.stringify({ event: 'push', data: values })),
    close: () => socket.close(),
  };
};

describe.each([
  { adapter: IoAdapter, connect: connectSocketIo },
  { adapter: WsAdapter, connect: connectWs },
])(
  'Gateway behind an interceptor with an async map ($adapter.name)',
  ({ adapter, connect }) => {
    let app: INestApplication;
    let client: Awaited<ReturnType<typeof connect>>;
    let replies: Array<[event: string, data: unknown]>;

    beforeEach(async () => {
      const testingModule = await Test.createTestingModule({
        providers: [AsyncMapGateway],
      }).compile();
      app = testingModule.createNestApplication();
      app.useLogger(false);
      app.useWebSocketAdapter(new adapter(app));
      await app.listen(3000);

      replies = [];
      client = await connect((event, data) => replies.push([event, data]));
    });

    it('should send the resolved values in order', async () => {
      client.push([1, 2, 4]);

      await expect
        .poll(() => replies, { timeout: 5000 })
        .toEqual([
          ['pop', 10],
          ['pop', 20],
          ['pop', 40],
        ]);
    });

    it('should send an exception in place of a rejected value', async () => {
      client.push([1, 3, 4]);

      await expect
        .poll(() => replies, { timeout: 5000 })
        .toEqual([
          ['pop', 10],
          [
            'exception',
            expect.objectContaining({ message: 'Internal server error' }),
          ],
        ]);
    });

    afterEach(async () => {
      client.close();
      await app.close();
    });
  },
);
