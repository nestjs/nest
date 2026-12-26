import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { INestApplication } from '@nestjs/common';
import { once } from 'events';
import * as http from 'http';
import * as net from 'net';
import { AppModule } from '../src/app.module.js';

const requestEvents = (port: number, agent: http.Agent) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/events', agent }, res =>
        resolve(res.resume()),
      )
      .on('error', reject);
  });

describe('Graceful Shutdown (Express)', () => {
  let app: INestApplication;

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('should allow in-flight requests to complete when return503OnClosing is enabled', async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter() as any, {
      return503OnClosing: true,
      logger: false,
    });
    await app.listen(0);
    const port = app.getHttpServer().address().port;

    const requestPromise = new Promise<string>((resolve, reject) => {
      http
        .get(
          `http://localhost:${port}/slow`,
          {
            // Explicitly close connection after response to speed up server shutdown
            headers: { Connection: 'close' },
          },
          res => {
            let data = '';
            res.on('data', c => (data += c));
            res.on('end', () => resolve(data));
          },
        )
        .on('error', reject);
    });

    // Wait to ensure request is processing
    await new Promise(r => setTimeout(r, 100));

    const closePromise = app.close();

    // The in-flight request should finish successfully
    const response = await requestPromise;
    expect(response).toBe('ok');

    await closePromise;
  }, 10000);

  it('should return 503 for NEW queued requests on existing connections during shutdown', async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter() as any, {
      return503OnClosing: true,
      logger: false,
    });
    await app.listen(0);
    const port = app.getHttpServer().address().port;

    // Force 1 socket to ensure queuing/reuse
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    // 1. Send Request A (slow) - occupies the socket
    const req1 = http.get(`http://localhost:${port}/slow`, { agent });

    // 2. Wait so Request A is definitely "in flight"
    await new Promise(r => setTimeout(r, 100));

    // 3. Trigger Shutdown (don't await yet)
    const closePromise = app.close();

    // Allow the microtask for prepareClose() to flush (sets isShuttingDown)
    await new Promise(r => setTimeout(r, 0));

    // 4. Send Request B immediately using the same agent.
    const statusPromise = new Promise<number>((resolve, reject) => {
      const req = http.get(`http://localhost:${port}/slow`, { agent }, res => {
        resolve(res.statusCode || 0);
      });
      req.on('error', reject);
    });

    // 5. Cleanup Request A
    req1.on('error', () => {});

    const status = await statusPromise;
    expect(status).toBe(503);

    await closePromise;
    agent.destroy();
  }, 10000);

  it('should close the kept-alive connection of a request in flight once it is answered', async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter() as any, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    // close() would wait this long for the connection to idle out
    server.keepAliveTimeout = 60_000;
    const port = server.address().port;
    const agent = new http.Agent({ keepAlive: true });

    try {
      const response = new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/slow', agent }, res =>
            res.resume().on('end', () => resolve(res)),
          )
          .on('error', reject);
      });
      await new Promise(r => setTimeout(r, 100));
      const closePromise = app.close();

      const res = await response;
      expect(res.statusCode).toBe(200);
      expect(res.headers.connection).toBe('close');
      await closePromise;
    } finally {
      agent.destroy();
    }
  }, 10000);

  it('should close soon after the shutdown hooks end an event stream', async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter() as any, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    // close() would wait this long for the connection to idle out
    server.keepAliveTimeout = 60_000;
    const { port } = server.address() as net.AddressInfo;
    const agent = new http.Agent({ keepAlive: true });

    try {
      await requestEvents(port, agent);
      await app.close();
    } finally {
      agent.destroy();
    }
  }, 10000);

  it('should not wait for a connection that has not sent a request', async () => {
    app = await NestFactory.create(AppModule, new ExpressAdapter() as any, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    const connected = once(server, 'connection');
    const { port } = server.address() as net.AddressInfo;
    const client = net.connect(port, '127.0.0.1');
    client.on('error', () => {});

    try {
      await connected;
      await app.close();
    } finally {
      client.destroy();
    }
  }, 10000);
});
