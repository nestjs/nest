import * as GRPC from '@grpc/grpc-js';
import * as ProtoLoader from '@grpc/proto-loader';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import {
  GrpcExceptionFilter,
  MicroserviceOptions,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { fail } from 'assert';
import { join } from 'path';
import request from 'supertest';
import { GrpcController } from '../src/grpc/grpc.controller.js';

describe('GRPC transport', () => {
  let server;
  let app: INestApplication;
  let client: any;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GrpcController],
    }).compile();

    app = module.createNestApplication();
    server = app.getHttpAdapter().getInstance();

    app.useGlobalFilters(new GrpcExceptionFilter());
    app.connectMicroservice<MicroserviceOptions>(
      {
        transport: Transport.GRPC,
        options: {
          package: ['math', 'math2'],
          protoPath: [
            join(import.meta.dirname, '../src/grpc/math.proto'),
            join(import.meta.dirname, '../src/grpc/math2.proto'),
          ],
        },
      },
      { inheritAppConfig: true },
    );

    // Start gRPC microservice
    await app.startAllMicroservices();
    await app.init();
    // Load proto-buffers for test gRPC dispatch
    const proto = ProtoLoader.loadSync(
      join(import.meta.dirname, '../src/grpc/math.proto'),
    ) as any;
    // Create Raw gRPC client object
    const protoGRPC = GRPC.loadPackageDefinition(proto) as any;
    // Create client connected to started services at standard 5000 port
    client = new protoGRPC.math.Math(
      'localhost:5000',
      GRPC.credentials.createInsecure(),
    );
  });

  it(`GRPC Sending and Receiving HTTP POST`, async () => {
    await request(server)
      .post('/sum')
      .send([1, 2, 3, 4, 5])
      .expect(200, { result: 15 });

    await request(server)
      .post('/upperMethod/sum')
      .send([1, 2, 3, 4, 5])
      .expect(200, { result: 15 });
  });

  it(`GRPC Receiving serialized Error`, async () => {
    await request(server)
      .post('/error?client=standard')
      .expect(200)
      .expect('false');

    await request(server)
      .post('/error?client=custom')
      .expect(200)
      .expect('true');
  });

  it('GRPC maps GrpcException to gRPC status code', async () => {
    const call = new Promise<void>((resolve, reject) => {
      client.alreadyExists({}, (err: any) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });

    await expect(call).rejects.toThrow(
      '6 ALREADY_EXISTS: email already exists',
    );
  });

  it('GRPC exception filter leaves HTTP exceptions to the HTTP layer', async () => {
    await request(server).get('/missing').expect(404, {
      statusCode: 404,
      message: 'Cannot GET /missing',
      error: 'Not Found',
    });
  });

  it(`GRPC Sending and Receiving HTTP POST (multiple proto)`, async () => {
    await request(server)
      .post('/multi/sum')
      .send([1, 2, 3, 4, 5])
      .expect(200, { result: 15 });

    await request(server)
      .post('/multi/sum2')
      .send([1, 2, 3, 4, 5])
      .expect(200, { result: 15 });
  });

  it('GRPC Sending and receiving Stream from RX handler', async () => {
    const callHandler = client.SumStream();

    callHandler.on('data', (msg: number) => {
      expect(msg).toEqual({ result: 15 });
      callHandler.cancel();
    });

    callHandler.on('error', (err: any) => {
      // We want to fail only on real errors while Cancellation error
      // is expected
      if (!String(err).toLowerCase().includes('cancelled')) {
        fail('gRPC Stream error happened, error: ' + err);
      }
    });

    return new Promise((resolve, reject) => {
      callHandler.write({ data: [1, 2, 3, 4, 5] });
      setTimeout(() => resolve(), 1000);
    });
  });

  it('GRPC Sending and receiving Stream from Call Passthrough handler', async () => {
    const callHandler = client.SumStreamPass();

    callHandler.on('data', (msg: number) => {
      expect(msg).toEqual({ result: 15 });
      callHandler.cancel();
    });

    callHandler.on('error', (err: any) => {
      // We want to fail only on real errors while Cancellation error
      // is expected
      if (!String(err).toLowerCase().includes('cancelled')) {
        fail('gRPC Stream error happened, error: ' + err);
      }
    });

    return new Promise((resolve, reject) => {
      callHandler.write({ data: [1, 2, 3, 4, 5] });
      setTimeout(() => resolve(), 1000);
    });
  });

  it(`GRPC with backpressure control`, async () => {
    // This test hit the gRPC server with 1000 messages, but the server
    // has to process large (> 1MB) messages, so it will definitely hit
    // issues where writing to the stream needs to be paused until a drain
    // event. Prior to this test, a bug existed where the server would
    // send the incorrect number of messages due to improper backpressure
    // handling that wrote messages more than once.
    const largeMessages = client.streamLargeMessages();
    // [0, 1, 2, ..., 999]
    const expectedIds = Array.from({ length: 1000 }, (_, n) => n);
    const receivedIds: number[] = [];

    await largeMessages.forEach(msg => {
      receivedIds.push(msg.id);
    });

    expect(receivedIds).toEqual(expectedIds);
  }, 30000);

  describe('streaming calls that error', () => {
    // We want to assert that the application does not crash when an error is encountered with an unhandledRejection
    // the best way to do that is to listen for the unhandledRejection event and fail the test if it is called
    let processSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      processSpy = vi.fn();
      process.on('unhandledRejection', processSpy);
    });

    afterEach(() => {
      process.off('unhandledRejection', processSpy);
    });

    it('should not crash when replying with an error', async () => {
      const call = new Promise<void>((resolve, reject) => {
        const stream = client.streamDivide({
          data: [{ dividend: 1, divisor: 0 }],
        });

        stream.on('data', () => {
          fail('Stream should not have emitted any data');
        });

        stream.on('error', err => {
          if (err.code !== GRPC.status.CANCELLED) {
            reject(err as Error);
          }
        });

        stream.on('end', () => {
          resolve();
        });
      });

      await expect(call).rejects.toThrow(
        '3 INVALID_ARGUMENT: dividing by 0 is not possible',
      );

      // if this fails the application has crashed
      expect(processSpy).not.toHaveBeenCalled();
    });
  });

  afterAll(async () => {
    await app.close();
  });
});

describe('GRPC transport (global validation pipe)', () => {
  it('should pass the messages of a stream to the handler', async () => {
    const module = await Test.createTestingModule({
      controllers: [GrpcController],
    }).compile();
    const protoPath = join(import.meta.dirname, '../src/grpc/math.proto');

    const app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: { package: 'math', protoPath },
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen();

    const proto = GRPC.loadPackageDefinition(
      ProtoLoader.loadSync(protoPath),
    ) as any;
    const client = new proto.math.Math(
      'localhost:5000',
      GRPC.credentials.createInsecure(),
    );
    const response = await new Promise<any>(resolve => {
      const call = client.sumStream({ deadline: Date.now() + 2000 });
      call.on('data', resolve);
      call.on('error', resolve);
      call.write({ data: [1, 2, 3] });
      call.end();
    });
    client.close();
    await app.close();

    expect(response).toEqual({ result: 6 });
  });
});
