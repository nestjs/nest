import { Controller, INestMicroservice } from '@nestjs/common';
import {
  ClientRedis,
  MessagePattern,
  MicroserviceOptions,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { once } from 'events';
import * as net from 'net';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Redis close', () => {
  let proxy: net.Server;
  let port: number;
  let sockets: Set<net.Socket>;
  let connections: number;
  // Who ended each connection first: Redis does after a "quit"
  let endedBy: Array<'redis' | 'client'>;
  let isSilent: boolean;
  let client: ClientRedis | undefined;
  let app: INestMicroservice | undefined;

  @Controller()
  class EchoController {
    @MessagePattern('redis-close.echo')
    echo(data: unknown) {
      return data;
    }
  }

  async function until(condition: () => boolean, what: string) {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${what}`);
      }
      await sleep(10);
    }
  }

  // Longer than it takes to give up on a server that does not answer, twice
  // over with "gracefulShutdown": first to unsubscribe, then to quit
  function closesInTime(closing: Promise<unknown>, limit: number) {
    return Promise.race([
      closing.then(() => true),
      sleep(limit).then(() => false),
    ]);
  }

  async function createServer(options: Record<string, unknown> = {}) {
    const module = await Test.createTestingModule({
      controllers: [EchoController],
    }).compile();
    app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.REDIS,
      options: { host: '127.0.0.1', port, ...options },
    });
    await app.listen();
    return app;
  }

  async function createClient() {
    client = new ClientRedis({ host: '127.0.0.1', port });
    await client.connect();
    return client;
  }

  beforeEach(async () => {
    sockets = new Set();
    connections = 0;
    endedBy = [];
    isSilent = false;
    client = undefined;
    app = undefined;
    // Stands between Nest and Redis. Once silent, it keeps the connections
    // open and passes nothing on, as a frozen server would: the commands get
    // no answer, and nothing tells the client that the connection is dead.
    proxy = net.createServer(downstream => {
      connections++;
      const upstream = net.connect(6379, '127.0.0.1');
      let isEnded = false;
      for (const [socket, peer, name] of [
        [downstream, upstream, 'client'],
        [upstream, downstream, 'redis'],
      ] as const) {
        sockets.add(socket);
        socket.on('data', chunk => {
          if (!isSilent) {
            peer.write(chunk);
          }
        });
        socket.on('end', () => {
          if (!isEnded) {
            isEnded = true;
            endedBy.push(name);
          }
          peer.end();
        });
        socket.on('error', () => peer.destroy());
        socket.on('close', () => {
          sockets.delete(socket);
          peer.destroy();
        });
      }
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    port = (proxy.address() as net.AddressInfo).port;
  });

  afterEach(async () => {
    // Ends what a close() still pending would leave behind
    sockets.forEach(socket => socket.destroy());
    await new Promise(resolve => proxy.close(resolve));
  });

  async function expectEveryConnectionClosedForGood() {
    await until(() => sockets.size === 0, 'the connections to be closed');
    const opened = connections;
    await sleep(300);
    expect(connections).toBe(opened);
  }

  it('should quit while Redis answers, for it to end the connections', async () => {
    await createClient();
    await createServer();

    expect(await closesInTime(client!.close(), 1000)).toBe(true);
    expect(await closesInTime(app!.close(), 1000)).toBe(true);

    await expectEveryConnectionClosedForGood();
    expect(endedBy).toEqual(['redis', 'redis', 'redis', 'redis']);
  });

  it('should close a client that Redis no longer answers', async () => {
    await createClient();
    isSilent = true;

    expect(await closesInTime(client!.close(), 8000)).toBe(true);

    await expectEveryConnectionClosedForGood();
    expect(endedBy).toEqual(['client', 'client']);
  });

  it('should close a server that Redis no longer answers', async () => {
    await createServer();
    isSilent = true;

    expect(await closesInTime(app!.close(), 8000)).toBe(true);

    await expectEveryConnectionClosedForGood();
    expect(endedBy).toEqual(['client', 'client']);
  });

  it('should close a server with "gracefulShutdown" that Redis no longer answers', async () => {
    await createServer({ gracefulShutdown: true });
    isSilent = true;

    expect(await closesInTime(app!.close(), 13000)).toBe(true);

    await expectEveryConnectionClosedForGood();
    expect(endedBy).toEqual(['client', 'client']);
  });
});
