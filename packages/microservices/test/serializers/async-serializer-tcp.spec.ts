import { AddressInfo, Server as NetServer } from 'net';
import { lastValueFrom, of, toArray } from 'rxjs';
import { ClientTCP } from '../../client/client-tcp.js';
import { NO_MESSAGE_HANDLER } from '../../constants.js';
import { ServerTCP } from '../../server/server-tcp.js';

/**
 * A serializer may return a promise (see "Serializer"). These run a real TCP
 * server and client, both with such a serializer.
 */
describe('async serializer over TCP', () => {
  const asyncSerializer = (delay = () => 0) => ({
    serialize: (value: any) =>
      new Promise(resolve => setTimeout(() => resolve(value), delay())),
  });
  let server: ServerTCP;
  let client: ClientTCP;
  let events: unknown[];

  const startClient = (serializer = asyncSerializer()) => {
    const port = (server.unwrap<NetServer>().address() as AddressInfo).port;
    client = new ClientTCP({ host: '127.0.0.1', port, serializer });
    return client.connect();
  };

  beforeEach(async () => {
    events = [];
    // Replies of a stream take longer the earlier they come
    let pendingReplies = 3;
    server = new ServerTCP({
      host: '127.0.0.1',
      port: 0,
      serializer: asyncSerializer(() => 10 * pendingReplies--),
    });
    server.addHandler('sum', async (data: number[]) => data[0] + data[1]);
    server.addHandler('stream', async () => of(1, 2, 3));
    server.addHandler(
      'created',
      async (data: unknown) => {
        events.push(data);
      },
      true,
    );
    await new Promise<void>((resolve, reject) =>
      server.listen(err => (err ? reject(err) : resolve())),
    );
  });

  afterEach(async () => {
    client?.close();
    await server.close();
  });

  it('should send a request and its reply', async () => {
    await startClient();
    await expect(lastValueFrom(client.send('sum', [1, 2]))).resolves.toBe(3);
  });

  it('should send the replies of a stream in order', async () => {
    await startClient();
    await expect(
      lastValueFrom(client.send('stream', {}).pipe(toArray())),
    ).resolves.toEqual([1, 2, 3]);
  });

  it('should send the error of a pattern without a handler', async () => {
    await startClient();
    await expect(lastValueFrom(client.send('unknown', {}))).rejects.toBe(
      NO_MESSAGE_HANDLER,
    );
  });

  it('should send an event', async () => {
    await startClient();
    await lastValueFrom(client.emit('created', { id: 1 }), {
      defaultValue: undefined,
    });
    await vi.waitFor(() => expect(events).toEqual([{ id: 1 }]));
  });

  it('should fail a request whose serializer rejects', async () => {
    const error = new Error('Cannot serialize');
    await startClient({ serialize: () => Promise.reject(error) });

    await expect(lastValueFrom(client.send('sum', [1, 2]))).rejects.toBe(error);
    expect(client['routingMap'].size).toBe(0);
  });
});
