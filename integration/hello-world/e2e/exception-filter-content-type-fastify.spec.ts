import {
  ArgumentsHost,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Header,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';

@Catch(HttpException)
class ObjectFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse()
      .status(exception.getStatus())
      .send({ error: exception.message });
  }
}

@Controller()
class ExportController {
  @Get('report.csv')
  @Header('Content-Type', 'text/csv')
  report() {
    throw new NotFoundException('No such report');
  }

  @Get('ok.csv')
  @Header('Content-Type', 'text/csv')
  ok() {
    return 'a,b';
  }
}

describe('Custom exception filter on a route with its own Content-Type (Fastify)', () => {
  let app: NestFastifyApplication;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      controllers: [ExportController],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.useGlobalFilters(new ObjectFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('should send the object the filter answers with', async () => {
    const res = await app.inject({ method: 'GET', url: '/report.csv' });

    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json()).toEqual({ error: 'No such report' });
  });

  it('should keep the type of a route that succeeds', async () => {
    const res = await app.inject({ method: 'GET', url: '/ok.csv' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.body).toBe('a,b');
  });
});
