import { All, Controller, Delete, Get, Head, Module, Options, Patch, Post, Put, QueryMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller('cats')
class CatsController {
  // 与 GET 共用 /cats 路径，通过 HTTP 方法区分处理器。
  @Post()
  create(): string {
    return 'This action adds a new cat';
  }

  @Get()
  findAll(): string {
    return 'This action returns all cats';
  }
}
@Module({ controllers: [CatsController] })
class CatsModule {}

@Controller('cats')
class PutCatsController {
  // 用单独的模块测试尚未支持的 PUT 方法，不影响 GET/POST 用例。
  @Put()
  update(): string {
    return 'This action updates a cat';
  }
}
@Module({ controllers: [PutCatsController] })
class PutCatsModule {}

@Controller('cats')
class DeleteCatsController {
  // 单独测试 DELETE 注册，避免影响其他方法的用例。
  @Delete()
  remove(): string {
    return 'This action removes a cat';
  }
}
@Module({ controllers: [DeleteCatsController] })
class DeleteCatsModule {}

@Controller('cats')
class PatchCatsController {
  // 单独测试 PATCH 注册，不影响现有方法用例。
  @Patch()
  updatePartial(): string {
    return 'This action partially updates a cat';
  }
}
@Module({ controllers: [PatchCatsController] })
class PatchCatsModule {}

@Controller('cats')
class OptionsCatsController {
  // 用单独的模块测试 OPTIONS 方法注册。
  @Options()
  describeOptions(): string {
    return 'This action handles OPTIONS';
  }
}
@Module({ controllers: [OptionsCatsController] })
class OptionsCatsModule {}

let headHandlerCalls = 0;

@Controller('cats')
class HeadCatsController {
  @Head()
  describeHead(): string {
    headHandlerCalls += 1;
    return 'This action handles HEAD';
  }
}

@Module({ controllers: [HeadCatsController] })
class HeadCatsModule {}

@Controller('cats')
class QueryCatsController {
  @QueryMethod()
  describeQuery(): string {
    return 'This action handles QUERY';
  }
}

@Module({ controllers: [QueryCatsController] })
class QueryCatsModule {}

let allHandlerCalls = 0;

@Controller('cats')
class AllCatsController {
  @All()
  handleAll(): string {
    allHandlerCalls += 1;
    return 'This action handles all methods';
  }
}

@Module({ controllers: [AllCatsController] })
class AllCatsModule {}

describe('路由：HTTP 请求方法装饰器（@Get/@Post/@Put/@Delete/@Patch/@Options/@Head/@QueryMethod/@All）', () => {
  // 同一路径的 GET 与 POST 应分别命中各自的控制器方法。
  it('同一路径下的 GET 和 POST 请求会各自命中对应的处理方法', async () => {
    const app = await NestFactory.create(CatsModule);
    await app.init();

    await request(app.getHttpServer()).get('/cats').expect(200).expect('This action returns all cats');

    await request(app.getHttpServer()).post('/cats').expect(201).expect('This action adds a new cat');
  });

  it('PUT 请求会命中 @Put 对应的处理方法', async () => {
    const app = await NestFactory.create(PutCatsModule);
    await app.init();

    await request(app.getHttpServer()).put('/cats').expect(200).expect('This action updates a cat');
  });

  it('DELETE 请求会命中 @Delete 对应的处理方法', async () => {
    const app = await NestFactory.create(DeleteCatsModule);
    await app.init();

    await request(app.getHttpServer()).delete('/cats').expect(200).expect('This action removes a cat');
  });

  it('PATCH 请求会命中 @Patch 对应的处理方法', async () => {
    const app = await NestFactory.create(PatchCatsModule);
    await app.init();

    await request(app.getHttpServer()).patch('/cats').expect(200).expect('This action partially updates a cat');
  });

  it('OPTIONS 请求会命中 @Options 对应的处理方法', async () => {
    const app = await NestFactory.create(OptionsCatsModule);
    await app.init();

    await request(app.getHttpServer()).options('/cats').expect(200).expect('This action handles OPTIONS');
  });

  it('HEAD 请求会命中 @Head 对应的处理方法并返回 200', async () => {
    headHandlerCalls = 0;
    const app = await NestFactory.create(HeadCatsModule);
    await app.init();

    await request(app.getHttpServer()).head('/cats').expect(200);
    expect(headHandlerCalls).toBe(1);
  });

  it('QUERY 请求会命中 @QueryMethod 对应的处理方法并返回响应文本', async () => {
    const app = await NestFactory.create(QueryCatsModule);
    await app.init();

    const server = app.getHttpServer().listen(0);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('无法获取测试服务器的端口');
      }

      const response = await fetch(`http://127.0.0.1:${address.port}/cats`, {
        method: 'QUERY',
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe('This action handles QUERY');
    } finally {
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      }
    }
  });

  it('GET、POST、DELETE 等多种请求方法都会统一交给 @All 处理器处理', async () => {
    allHandlerCalls = 0;
    const app = await NestFactory.create(AllCatsModule);
    await app.init();

    const httpServer = app.getHttpServer();

    await request(httpServer).get('/cats').expect(200).expect('This action handles all methods');
    await request(httpServer).post('/cats').expect(200).expect('This action handles all methods');
    await request(httpServer).delete('/cats').expect(200).expect('This action handles all methods');

    expect(allHandlerCalls).toBe(3);
  });
});
