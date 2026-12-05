import { AddressInfo, createServer, Socket } from 'net';
import { ServerNats } from '../../server/server-nats.js';

/**
 * Speaks enough of the NATS protocol for the real client. On UNSUB, it first
 * delivers a message to the subscription, as a NATS server does with a
 * message it routed to the subscription before it processed the UNSUB.
 */
function startNatsServerStub(message: object) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write(
      'INFO {"server_id":"stub","version":"2.10.0","proto":1,"headers":true,"max_payload":1048576}\r\n',
    );
    const subjects = new Map<string, string>();
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const [op, ...args] = buffer.slice(0, end).split(' ');
        buffer = buffer.slice(end + 2);
        if (op === 'PING') {
          socket.write('PONG\r\n');
        } else if (op === 'SUB') {
          // SUB <subject> [queue group] <sid>
          subjects.set(args[args.length - 1], args[0]);
        } else if (op === 'UNSUB' && subjects.has(args[0])) {
          const payload = JSON.stringify(message);
          socket.write(
            `MSG ${subjects.get(args[0])} ${args[0]} ${Buffer.byteLength(payload)}\r\n${payload}\r\n`,
          );
          subjects.delete(args[0]);
        }
      }
    });
  });
  return new Promise<{ port: number; stop: () => Promise<void> }>(resolve =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        stop: () =>
          new Promise<void>(done => {
            sockets.forEach(socket => socket.destroy());
            server.close(() => done());
          }),
      }),
    ),
  );
}

describe('ServerNats graceful shutdown', () => {
  it('should handle a message the NATS server routed before the unsubscription', async () => {
    const stub = await startNatsServerStub({
      pattern: 'orders.created',
      data: { id: 1 },
    });
    const received: unknown[] = [];
    const server = new ServerNats({
      servers: `nats://127.0.0.1:${stub.port}`,
      gracefulShutdown: true,
      gracePeriod: 2000,
    });
    server.addHandler(
      'orders.created',
      async (data: unknown) => {
        received.push(data);
      },
      true,
    );

    try {
      await new Promise<void>((resolve, reject) =>
        server.listen(err => (err ? reject(err) : resolve())),
      );
      // Lets the SUB reach the stub
      await new Promise(resolve => setTimeout(resolve, 50));

      await server.close();

      expect(received).toEqual([{ id: 1 }]);
    } finally {
      await stub.stop();
    }
  });
});
