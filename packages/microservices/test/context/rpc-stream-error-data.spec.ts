import {
  ArgumentsHost,
  CallHandler,
  Catch,
  Controller,
  ExceptionFilter,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import {
  ClientTCP,
  MessagePattern,
  MicroserviceOptions,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import * as net from 'net';
import { firstValueFrom, Observable, throwError, timeout } from 'rxjs';

@Catch()
class DataProbeFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    const data = host.switchToRpc().getData();
    return throwError(() => ({
      status: 'error',
      message: 'filtered',
      sawData: data !== undefined,
    }));
  }
}

@Injectable()
class PassThroughInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle();
  }
}

function failingStream() {
  return new Observable<never>(subscriber => {
    const timer = setTimeout(
      () => subscriber.error(new Error('stream boom')),
      10,
    );
    return () => clearTimeout(timer);
  });
}

@Controller()
@UseFilters(DataProbeFilter)
class ProbeController {
  @MessagePattern('stream')
  stream() {
    return failingStream();
  }

  @MessagePattern('throw')
  throwNow() {
    throw new Error('boom');
  }

  @UseInterceptors(PassThroughInterceptor)
  @MessagePattern('intercepted-stream')
  interceptedStream() {
    return failingStream();
  }

  @UseInterceptors(PassThroughInterceptor)
  @MessagePattern('intercepted-throw')
  interceptedThrow() {
    throw new Error('boom');
  }

  @UseInterceptors(PassThroughInterceptor)
  @MessagePattern('intercepted-async-stream')
  async interceptedAsyncStream() {
    return failingStream();
  }
}

describe('RPC exception filters on a handler stream error', () => {
  let app: any;
  let client: ClientTCP | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await app?.close();
    app = undefined;
  });

  async function connect() {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    const microservice = app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });
    await app.startAllMicroservices();
    await app.init();
    const { port } = microservice
      .unwrap<net.Server>()
      .address() as net.AddressInfo;
    client = new ClientTCP({ host: '127.0.0.1', port });
    await client.connect();
  }

  function call(pattern: string) {
    return firstValueFrom(
      client!.send(pattern, { big: 'message' }).pipe(timeout(1000)),
    );
  }

  it('keeps the message data for an error thrown before the handler returns', async () => {
    await connect();

    await expect(call('throw')).rejects.toEqual({
      status: 'error',
      message: 'filtered',
      sawData: true,
    });
    await expect(call('intercepted-throw')).rejects.toEqual({
      status: 'error',
      message: 'filtered',
      sawData: true,
    });
  });

  it('gives the filters no message data for the errors of an open stream', async () => {
    await connect();

    await expect(call('stream')).rejects.toEqual({
      status: 'error',
      message: 'filtered',
      sawData: false,
    });
    await expect(call('intercepted-stream')).rejects.toEqual({
      status: 'error',
      message: 'filtered',
      sawData: false,
    });
    await expect(call('intercepted-async-stream')).rejects.toEqual({
      status: 'error',
      message: 'filtered',
      sawData: false,
    });
  });
});
