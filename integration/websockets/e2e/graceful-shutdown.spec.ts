import {
  INestApplication,
  type NestApplicationOptions,
  type Type,
} from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import {
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { once } from 'events';
import type { AddressInfo } from 'net';
import { setTimeout } from 'timers/promises';
import { from, lastValueFrom, map, mergeMap, Subject } from 'rxjs';
import type { Server, Socket as ServerSocket } from 'socket.io';
import { Manager, type ManagerOptions, type Socket } from 'socket.io-client';
import WebSocket from 'ws';

const BURST_SIZE = 50;
// Too large to be sent in one go
const LARGE_SIZE = 10_000_000;

// Lets the pending handlers finish
let release$: Subject<void>;

abstract class SlowGateway {
  @WebSocketServer()
  readonly server: Server;
  readonly started$ = new Subject<unknown>();
  readonly connections: ServerSocket['conn'][] = [];

  handleConnection(client: ServerSocket) {
    this.connections.push(client.conn);
  }

  @SubscribeMessage('ack')
  async ack(_client: ServerSocket, data: unknown) {
    this.started$.next(data);
    await lastValueFrom(release$);
    return data;
  }

  @SubscribeMessage('burst')
  burst() {
    this.started$.next('burst');
    return release$.pipe(
      mergeMap(() => from(Array(BURST_SIZE).keys())),
      map(data => ({ event: 'burst', data })),
    );
  }
}

@WebSocketGateway()
class RootGateway extends SlowGateway {}

@WebSocketGateway({ namespace: 'chat' })
class ChatGateway extends SlowGateway {}

@WebSocketGateway({ path: '/other' })
class OtherPathGateway extends SlowGateway {}

@WebSocketGateway({ namespace: 'refusing' })
class RefusingGateway {
  handleConnection(client: ServerSocket) {
    client.conn.close();
  }
}

const countTimers = () =>
  process.getActiveResourcesInfo().filter(type => type === 'Timeout').length;

describe('IoAdapter (graceful shutdown)', () => {
  let app: INestApplication;
  let adapter: IoAdapter;
  let url: string;
  let managers: Manager[];

  async function createApp(
    gateways: Type<unknown>[],
    adapterOptions: ConstructorParameters<typeof IoAdapter>[1] = {
      gracefulShutdown: true,
      // Longer than a test may take
      gracePeriod: 60_000,
    },
    appOptions?: NestApplicationOptions,
  ) {
    const module = await Test.createTestingModule({
      providers: gateways,
    }).compile();
    app = module.createNestApplication(appOptions);
    adapter = new IoAdapter(app, adapterOptions);
    app.useWebSocketAdapter(adapter);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${port}`;
  }

  function createManager(options: Partial<ManagerOptions>) {
    const manager = new Manager(url, { reconnection: false, ...options });
    managers.push(manager);
    return manager;
  }

  function next(socket: Socket, event: string) {
    return new Promise(resolve => socket.once(event, resolve));
  }

  async function connect(socket: Socket) {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }

  // An Engine.IO client that only polls when it is told to
  async function openPollingSession() {
    const endpoint = `${url}/socket.io/?EIO=4&transport=polling`;
    const handshake = await (await fetch(endpoint)).text();
    const { sid } = JSON.parse(handshake.slice(1));
    return {
      sid,
      send: (packet: string) =>
        fetch(`${endpoint}&sid=${sid}`, { method: 'POST', body: packet }),
      poll: async () => (await fetch(`${endpoint}&sid=${sid}`)).text(),
    };
  }

  // Sends a message, and waits until its handler is running
  async function send(gateway: Type<SlowGateway>, socket: Socket, data = 'ok') {
    const { started$ } = app.get(gateway);
    const started = new Promise<void>(resolve =>
      started$.subscribe(started => started === data && resolve()),
    );
    const reply = socket.timeout(5000).emitWithAck('ack', data);
    await started;
    return { reply };
  }

  function release() {
    release$.next();
    release$.complete();
  }

  beforeEach(() => {
    managers = [];
    release$ = new Subject();
  });

  afterEach(async () => {
    release();
    managers.forEach(manager => manager.engine?.close());
    await app.close();
  });

  describe.each(['websocket', 'polling'] as const)('over %s', transport => {
    it('should deliver the replies of every namespace, and leave nothing behind', async () => {
      const timersBefore = countTimers();
      await createApp([RootGateway, ChatGateway]);
      const manager = createManager({ transports: [transport] });
      const root = await connect(manager.socket('/'));
      const chat = await connect(manager.socket('/chat'));
      const received: number[] = [];
      chat.on('burst', data => received.push(data));
      const burstStarted = new Promise(resolve =>
        app.get(ChatGateway).started$.subscribe(resolve),
      );
      chat.emit('burst');
      await burstStarted;
      const { reply } = await send(RootGateway, root);
      const disconnected = next(chat, 'disconnect');
      const { server } = app.get(RootGateway);
      const [serverSocket] = server.sockets.sockets.values();
      const reason = once(serverSocket, 'disconnect');
      const warn = vi.spyOn(adapter['logger'], 'warn');

      const closed = app.close();
      await vi.waitFor(() =>
        expect(adapter['closingServers'].has(server)).toBe(true),
      );
      release();

      expect(await reply).toBe('ok');
      await closed;
      expect(await disconnected).toBe('transport close');
      expect(await reason).toContain('server shutting down');
      expect(received).toEqual([...Array(BURST_SIZE).keys()]);
      expect(warn).not.toHaveBeenCalled();
      manager.engine.close();
      expect(countTimers()).toBeLessThanOrEqual(timersBefore);
      await vi.waitFor(() =>
        expect(adapter['trackedConnections'].size).toBe(0),
      );
    });

    it('should send what is queued before "forceCloseConnections" applies', async () => {
      await createApp([ChatGateway], undefined, {
        forceCloseConnections: true,
      });
      const socket = await connect(
        createManager({ transports: [transport] }).socket('/chat'),
      );
      const { reply } = await send(ChatGateway, socket);
      const received = next(socket, 'large');
      const { server } = app.get(ChatGateway);
      // Keeps the transport busy, so that what follows is queued
      server.emit('small');
      server.emit('large', 'x'.repeat(LARGE_SIZE));
      const broadcasts = setInterval(() => server.emit('small'), 1);

      release();
      await app.close();
      clearInterval(broadcasts);

      expect(await received).toHaveLength(LARGE_SIZE);
      expect(await reply).toBe('ok');
    });

    it('should keep the connection of a client that opens another namespace meanwhile', async () => {
      await createApp([RootGateway, ChatGateway]);
      const manager = createManager({ transports: [transport] });
      const root = await connect(manager.socket('/'));
      const { reply } = await send(RootGateway, root);

      const closed = app.close();
      const late = await connect(manager.socket('/chat'));
      const received: unknown[] = [];
      late.onAny(event => received.push(event));
      app.get(ChatGateway).server.emit('broadcast');
      release();

      expect(await reply).toBe('ok');
      await closed;
      expect(received).toEqual([]);
      expect(app.get(ChatGateway).connections).toEqual([]);
    });

    it('should refuse new clients and ignore new messages meanwhile', async () => {
      await createApp([RootGateway]);
      const socket = await connect(
        createManager({ transports: [transport] }).socket('/'),
      );
      const { reply } = await send(RootGateway, socket);
      const started: unknown[] = [];
      app.get(RootGateway).started$.subscribe(data => started.push(data));

      const closed = app.close();
      socket.emit('ack', 'new');
      const late = createManager({ transports: [transport] }).socket('/');
      await expect(connect(late)).rejects.toThrow(/error/);
      const response = await fetch(`${url}/socket.io/?EIO=4&transport=polling`);
      expect(response.status).toBe(503);
      release();

      expect(await reply).toBe('ok');
      await closed;
      expect(started).toEqual([]);
      expect(app.get(RootGateway).connections).toHaveLength(1);
    });
  });

  it('should wait for the clients of every server on the same HTTP server', async () => {
    await createApp([RootGateway, OtherPathGateway]);
    await connect(createManager({ transports: ['polling'] }).socket('/'));
    const other = await connect(
      createManager({ transports: ['polling'], path: '/other' }).socket('/'),
    );
    const { reply } = await send(OtherPathGateway, other);

    // Answers the pending poll, so that the reply has to wait for another one
    app.get(OtherPathGateway).server.emit('small');
    const closed = app.close();
    release();

    expect(await reply).toBe('ok');
    await closed;
  });

  it('should not wait for a client that has opened no namespace', async () => {
    await createApp([RootGateway]);
    await openPollingSession();

    await app.close();
  });

  it.each([
    { state: 'has replies queued for it', polls: 0 },
    { state: 'is between two polls', polls: 1 },
  ])(
    'should not wait for a polling client that leaves when it $state',
    async ({ polls }) => {
      await createApp([RootGateway]);
      const session = await openPollingSession();
      await session.send('40');
      for (let i = 0; i < polls; i++) {
        await session.poll();
      }

      const closed = app.close();
      await session.send('1');

      await closed;
    },
  );

  it('should not wait for later broadcasts to a polling client with "forceCloseConnections"', async () => {
    await createApp([RootGateway], undefined, { forceCloseConnections: true });
    const session = await openPollingSession();
    await session.send('40');

    const closed = app.close();
    expect(await session.poll()).toMatch(/^40/);
    app.get(RootGateway).server.emit('small');
    // May be cut off along with the connection
    session.poll().catch(() => undefined);

    await closed;
  });

  it('should let websocket clients close before "forceCloseConnections" applies', async () => {
    await createApp([RootGateway], undefined, { forceCloseConnections: true });
    const socket = await connect(
      createManager({ transports: ['websocket'] }).socket('/'),
    );
    let code: number | undefined;
    socket.once('disconnect', (_, details: any) => {
      code = details.context.code;
    });

    const disconnected = next(socket, 'disconnect');
    await app.close();
    expect(adapter['trackedConnections'].size).toBe(0);
    await disconnected;

    // 1006 if the connection was destroyed, which can drop the last reply
    expect(code).toBe(1005);
  });

  it('should not wait for websocket clients that leave with "forceCloseConnections"', async () => {
    await createApp([RootGateway, RefusingGateway], undefined, {
      forceCloseConnections: true,
    });
    const socket = await connect(
      createManager({ transports: ['websocket'] }).socket('/'),
    );
    socket.disconnect();
    await once(app.get(RootGateway).connections[0], 'close');
    await next(
      createManager({ transports: ['websocket'] }).socket('/refusing'),
      'disconnect',
    );
    const ws = new WebSocket(`${url}/socket.io/?EIO=4&transport=websocket`);
    await once(ws, 'message');
    ws.send('40');
    await once(ws, 'message');
    // So that it still has a message to read when it leaves
    ws.pause();
    app.get(RootGateway).server.emit('large', 'x'.repeat(LARGE_SIZE));

    const closed = app.close();
    await setTimeout(50);
    ws.terminate();

    await closed;
  });

  it('should send the replies of a client that is disconnected right after them', async () => {
    await createApp([RootGateway]);
    const session = await openPollingSession();
    await session.send('40');
    app.get(RootGateway).server.disconnectSockets();

    const closed = app.close();

    // The connect packet of the namespace, and the disconnect packet
    expect(await session.poll()).toMatch(/^40.*41$/s);
    await session.poll();
    await closed;
  });

  it('should send the large replies of a websocket client that is disconnected with "forceCloseConnections"', async () => {
    await createApp([RootGateway], undefined, { forceCloseConnections: true });
    const socket = await connect(
      createManager({ transports: ['websocket'] }).socket('/'),
    );
    const received: number[] = [];
    socket.on('large', data => received.push(data.length));
    const disconnected = next(socket, 'disconnect');
    const {
      server,
      connections: [connection],
    } = app.get(RootGateway);
    server.emit('large', 'x'.repeat(LARGE_SIZE));
    server.emit('large', 'x'.repeat(LARGE_SIZE));
    server.disconnectSockets(true);
    // The websocket is still sending at this point
    await once(connection, 'close');

    await app.close();

    await disconnected;
    expect(received).toEqual([LARGE_SIZE, LARGE_SIZE]);
  });

  it('should not wait for a poll of a client that upgrades instead', async () => {
    await createApp([RootGateway]);
    const session = await openPollingSession();
    await session.send('40');
    await session.poll();
    const ws = new WebSocket(
      `${url}/socket.io/?EIO=4&transport=websocket&sid=${session.sid}`,
    );
    await once(ws, 'open');
    ws.send('2probe');
    await once(ws, 'message');

    const closed = app.close();
    ws.send('5');

    await closed;
  });

  it('should keep the connections of a server that is not being closed', async () => {
    await createApp([RootGateway, OtherPathGateway], undefined, {
      forceCloseConnections: true,
    });
    const socket = await connect(createManager({}).socket('/'));

    await adapter.close(app.get(OtherPathGateway).server);

    const { reply } = await send(RootGateway, socket);
    release();
    expect(await reply).toBe('ok');
  });

  it('should close the connections once the grace period is over', async () => {
    await createApp([RootGateway], { gracefulShutdown: true, gracePeriod: 50 });
    const socket = await connect(createManager({}).socket('/'));
    const { reply } = await send(RootGateway, socket);
    const disconnected = expect(reply).rejects.toThrow();
    const warn = vi
      .spyOn(adapter['logger'], 'warn')
      .mockImplementation(() => undefined);

    await app.close();

    await disconnected;
    expect(warn).toHaveBeenCalledOnce();
  });

  it('should not wait by default', async () => {
    await createApp([RootGateway], { gracePeriod: 50 });
    const socket = await connect(createManager({}).socket('/'));
    const { reply } = await send(RootGateway, socket);
    const disconnected = expect(reply).rejects.toThrow();
    // A client with a packet queued that it never polls for
    await (await openPollingSession()).send('40');
    expect(adapter['trackedConnections'].size).toBe(0);
    const warn = vi.spyOn(adapter['logger'], 'warn');

    await app.close();

    await disconnected;
    expect(warn).not.toHaveBeenCalled();
    const { server } = app.get(RootGateway);
    expect(adapter['closingServers'].has(server)).toBe(false);
  });
});
