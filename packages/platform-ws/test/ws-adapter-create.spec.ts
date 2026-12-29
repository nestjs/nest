import { once } from 'events';
import { createServer, get } from 'http';
import { type AddressInfo, connect } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { WsAdapter } from '../adapters/ws-adapter.js';

const host = '127.0.0.1';

// Without a host, port 0 can give a port that another process holds on
// 127.0.0.1 (macOS), and a client would reach that process
const getFreePort = async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, host, resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  return port;
};

describe('WsAdapter create options', () => {
  let adapter: WsAdapter;
  let server: WebSocketServer | undefined;
  beforeEach(() => {
    adapter = new WsAdapter();
  });
  afterEach(async () => {
    if (server) await adapter.close(server);
    await adapter.dispose();
  });

  it.each(['omitted', 'undefined', 'explicit'] as const)(
    'accepts %s options and serves a real connection',
    async mode => {
      const path = mode === 'explicit' ? '/live' : '/';
      server =
        mode === 'omitted'
          ? adapter.create(await getFreePort())
          : mode === 'undefined'
            ? adapter.create(await getFreePort(), undefined)
            : adapter.create(0, { path, host });
      server!.on('connection', client => client.send('ready'));
      await once(server!, 'listening');
      const port = (server!.address() as { port: number }).port;
      const client = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      try {
        const [message] = await once(client, 'message');
        expect(message.toString()).toBe('ready');
      } finally {
        client.terminate();
      }
    },
  );
});

describe('WsAdapter maxPayload', () => {
  const limit = 1024 * 1024;
  let adapter: WsAdapter;
  let server: WebSocketServer;
  afterEach(async () => {
    await adapter.close(server);
    await adapter.dispose();
  });

  // Resolves with the close code, or 'open' if the server took the message
  const sendOfSize = async (size: number) => {
    // ws reports the message it refused as an error of the client
    vi.spyOn(adapter['logger'], 'error').mockImplementation(() => undefined);
    server.on('connection', client =>
      client.on('message', () => client.send('received')),
    );
    if (!server.address()) {
      await once(server, 'listening');
    }
    const port = (server.address() as { port: number }).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(client, 'open');
    client.send(Buffer.alloc(size));
    return new Promise<number | 'open'>(resolve => {
      client.once('message', () => {
        resolve('open');
        client.terminate();
      });
      client.once('close', code => resolve(code));
    });
  };

  it('should close a client that sends a message larger than 1 MB by default', async () => {
    adapter = new WsAdapter();
    server = adapter.create(0, { host });

    expect(await sendOfSize(limit + 1)).toBe(1009);
  });

  it('should take a message of 1 MB by default', async () => {
    adapter = new WsAdapter();
    server = adapter.create(0, { host });

    expect(await sendOfSize(limit)).toBe('open');
  });

  it('should take the limit from the adapter options', async () => {
    adapter = new WsAdapter(undefined, { maxPayload: 1024 });
    server = adapter.create(0, { host });

    expect(await sendOfSize(1025)).toBe(1009);
  });

  it('should use the default limit for a "maxPayload" that is not a number', async () => {
    adapter = new WsAdapter(undefined, { maxPayload: NaN });
    server = adapter.create(0, { host });

    expect(await sendOfSize(limit + 1)).toBe(1009);
  });

  it('should use the limit of the adapter for a gateway "maxPayload" that is not a number', () => {
    adapter = new WsAdapter(createServer(), { maxPayload: 1024 });
    const options = { path: '/live', maxPayload: NaN };
    server = adapter.create(0, options);

    expect(server.options.maxPayload).toBe(1024);
  });

  it('should use the defaults for the other limits when they are not numbers', () => {
    adapter = new WsAdapter(undefined, {
      maxConcurrentMessages: NaN,
      maxSendBufferSize: NaN,
      unclaimedUpgradeTimeout: NaN,
    });
    const defaults = new WsAdapter();

    for (const key of [
      'maxConcurrentMessages',
      'maxSendBufferSize',
      'unclaimedUpgradeTimeout',
    ] as const) {
      expect(adapter[key]).toBe(defaults[key]);
      expect(adapter[key]).toBeGreaterThan(0);
    }
    server = adapter.create(0);
  });

  it('should let the "maxPayload" of a gateway take precedence', async () => {
    adapter = new WsAdapter(undefined, { maxPayload: 1024 });
    const options = { host, maxPayload: 2 * limit };
    server = adapter.create(0, options);

    expect(await sendOfSize(limit + 1)).toBe('open');
    expect(options).toEqual({ host, maxPayload: 2 * limit });
  });

  it('should apply the limit to a gateway on the HTTP server', () => {
    adapter = new WsAdapter(createServer());
    const options = { path: '/live' };
    server = adapter.create(0, options);

    expect(server.options.maxPayload).toBe(limit);
    expect(options).toEqual({ path: '/live' });
  });
});

describe('WsAdapter createWithoutListener', () => {
  it('should create a server that does not listen', async () => {
    const adapter = new WsAdapter();
    const server = adapter.createWithoutListener({ path: '/live' });

    expect(server.options.noServer).toBe(true);
    expect(() => server.address()).toThrow(/noServer/);
    await adapter.close(server);
  });

  it('should refuse a namespace, as create() does', () => {
    const adapter = new WsAdapter();
    vi.spyOn(adapter['logger'], 'error').mockImplementation(() => undefined);

    expect(() => adapter.createWithoutListener({ namespace: '/chat' })).toThrow(
      /does not support namespaces/,
    );
  });
});

describe('WsAdapter allowRequest', () => {
  const create = (options: Record<string, unknown>) => {
    const adapter = new WsAdapter(createServer());
    const warn = vi
      .spyOn(adapter['logger'], 'warn')
      .mockImplementation(() => undefined);
    adapter.create(0, { path: '/live', ...options });
    return { adapter, warn };
  };

  it('should refuse a gateway with only "allowRequest"', async () => {
    const adapter = new WsAdapter(createServer());
    vi.spyOn(adapter['logger'], 'error').mockImplementation(() => undefined);

    expect(() =>
      adapter.create(0, { path: '/live', allowRequest: () => undefined }),
    ).toThrow(/does not call "allowRequest"/);
    await adapter.dispose();
  });

  it('should not warn when the gateway sets "verifyClient" too', async () => {
    const { adapter, warn } = create({
      allowRequest: () => undefined,
      verifyClient: () => true,
    });

    expect(warn).not.toHaveBeenCalled();
    await adapter.dispose();
  });
});

describe('WsAdapter on a port of its own', () => {
  // A client that connects and never sends a request
  const connectSilently = async (port: number) => {
    const socket = connect(port, '127.0.0.1');
    // reset when the server closes it
    socket.on('error', () => undefined);
    await once(socket, 'connect');
    return socket;
  };
  const settlesWithin = (promise: Promise<unknown>, ms: number) =>
    Promise.race([
      promise.then(() => 'settled'),
      new Promise(resolve => setTimeout(() => resolve('pending'), ms)),
    ]);

  it.each([
    ['without a path', undefined],
    ['with a path', '/live'],
  ])(
    'should not wait for a connection that sent nothing when it closes %s',
    async (_, path) => {
      const adapter = new WsAdapter();
      const port = await getFreePort();
      const server = adapter.create(port, { path, host: '127.0.0.1' });
      const httpServer =
        adapter['httpServersRegistry'].get(port) ??
        adapter['ownHttpServers'].get(server);
      if (!httpServer.listening) {
        await once(httpServer, 'listening');
      }
      // Node 24 closes such connections in close() by itself, Node 20 and 22
      // wait for them
      const closeAll = vi.spyOn(httpServer, 'closeAllConnections');
      const socket = await connectSilently(port);
      const ended = new Promise(resolve => socket.once('close', resolve));

      const closed = adapter.close(server).then(() => adapter.dispose());

      expect(await settlesWithin(closed, 2000)).toBe('settled');
      expect(closeAll).toHaveBeenCalled();
      await ended;
    },
  );

  it('should free the port when the gateway closes its server by itself', async () => {
    const adapter = new WsAdapter();
    const port = await getFreePort();
    const server = adapter.create(port, { host: '127.0.0.1' });
    await once(server, 'listening');

    await new Promise(resolve => server.close(resolve));

    const httpServer = adapter['ownHttpServers'].get(server);
    await adapter['closingHttpServers'].get(httpServer);
    expect(httpServer.listening).toBe(false);
    await adapter.close(server);
  });

  it('should still serve a client and answer other requests with 426 without a path', async () => {
    const adapter = new WsAdapter();
    const port = await getFreePort();
    const server = adapter.create(port, { host: '127.0.0.1' });
    server.on('connection', client => client.send('ready'));
    await once(server, 'listening');
    expect((server.address() as AddressInfo).port).toBe(port);

    const status = await new Promise(resolve =>
      get(`http://127.0.0.1:${port}/`, response => {
        response.resume();
        resolve(response.statusCode);
      }),
    );
    expect(status).toBe(426);
    const client = new WebSocket(`ws://127.0.0.1:${port}/anything`);
    const [message] = await once(client, 'message');
    expect(message.toString()).toBe('ready');
    client.terminate();
    await adapter.close(server);
  });
});
