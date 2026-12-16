import { AddressInfo, Socket, createServer } from 'net';
import { ServerMqtt } from '../../server/server-mqtt.js';

/**
 * Speaks enough MQTT 3.1.1 for the real client: answers CONNECT and
 * SUBSCRIBE, and never answers UNSUBSCRIBE.
 */
function startMqttBrokerStub() {
  const sockets = new Set<Socket>();
  let markSubscribed!: () => void;
  const subscribed = new Promise<void>(resolve => (markSubscribed = resolve));
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let multiplier = 1;
        let length = 0;
        let index = 1;
        let byte: number;
        do {
          if (index >= buffer.length) return;
          byte = buffer[index++];
          length += (byte & 127) * multiplier;
          multiplier *= 128;
        } while ((byte & 128) !== 0);
        if (buffer.length < index + length) return;
        const type = buffer[0] >> 4;
        const variable = buffer.subarray(index, index + length);
        buffer = buffer.subarray(index + length);
        if (type === 1) {
          socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (type === 8) {
          const packetId = variable.readUInt16BE(0);
          let pos = 2;
          let count = 0;
          while (pos < variable.length) {
            const topicLength = variable.readUInt16BE(pos);
            pos += 2 + topicLength + 1;
            count++;
          }
          const payload = Buffer.alloc(2 + count);
          payload.writeUInt16BE(packetId, 0);
          socket.write(
            Buffer.concat([Buffer.from([0x90, payload.length]), payload]),
          );
          markSubscribed();
        } else if (type === 10) {
          // UNSUBSCRIBE: deliberately no UNSUBACK
        } else if (type === 12) {
          socket.write(Buffer.from([0xd0, 0x00]));
        } else if (type === 14) {
          socket.end();
        }
      }
    });
  });
  return new Promise<{
    port: number;
    subscribed: Promise<void>;
    stop: () => Promise<void>;
  }>(resolve =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        subscribed,
        stop: () =>
          new Promise<void>(done => {
            sockets.forEach(socket => socket.destroy());
            server.close(() => done());
          }),
      }),
    ),
  );
}

describe('ServerMqtt graceful shutdown', () => {
  it('should close within "gracePeriod" when the broker ignores the unsubscribe', async () => {
    const stub = await startMqttBrokerStub();
    const server = new ServerMqtt({
      url: `mqtt://127.0.0.1:${stub.port}`,
      gracefulShutdown: true,
      gracePeriod: 300,
    });
    server.addHandler('orders.created', async () => {}, true);

    try {
      await new Promise<void>((resolve, reject) =>
        server.listen(err => (err ? reject(err) : resolve())),
      );
      await stub.subscribed;
      const start = Date.now();
      const closed = await Promise.race([
        server.close().then(() => true),
        new Promise<false>(resolve => setTimeout(() => resolve(false), 2000)),
      ]);

      expect(closed).toBe(true);
      expect(Date.now() - start).toBeLessThan(2000);
    } finally {
      await stub.stop();
    }
  });
});
