import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller()
class RouteWildcardsController {
  @Get('abcd/*')
  findAll(): string {
    return 'This route uses a wildcard';
  }
}

@Module({ controllers: [RouteWildcardsController] })
class RouteWildcardsModule {}

@Controller()
class LiteralCharactersController {
  @Get('abcd-ef')
  findHyphen(): string {
    return 'This route contains a hyphen';
  }

  @Get('abcd.ef')
  findDot(): string {
    return 'This route contains a dot';
  }
}

@Module({ controllers: [LiteralCharactersController] })
class LiteralCharactersModule {}

@Controller()
class MiddleWildcardController {
  @Get('ab{*splat}cd')
  findAll(): string {
    return 'This route uses a named middle wildcard';
  }
}

@Module({ controllers: [MiddleWildcardController] })
class MiddleWildcardModule {}

describe('路由：通配符与字面量路径匹配', () => {
  it('尾部通配符 abcd/* 可以匹配空子路径以及多级子路径', async () => {
    const app = await NestFactory.create(RouteWildcardsModule);
    await app.init();

    for (const path of ['/abcd/', '/abcd/123', '/abcd/abc']) {
      await request(app.getHttpServer()).get(path).expect(200).expect('This route uses a wildcard');
    }
  });

  it('路径中的连字符 - 和点号 . 会按字面量精确匹配，不匹配其他字符', async () => {
    const app = await NestFactory.create(LiteralCharactersModule);
    await app.init();

    const httpServer = app.getHttpServer();

    await request(httpServer).get('/abcd-ef').expect(200).expect('This route contains a hyphen');
    await request(httpServer).get('/abcd.ef').expect(200).expect('This route contains a dot');
    await request(httpServer).get('/abcd_ef').expect(404);
    await request(httpServer).get('/abcdXef').expect(404);
  });

  it('路径中间的可选命名通配符 ab{*splat}cd，能匹配无内容、单段或多层嵌套路径', async () => {
    const app = await NestFactory.create(MiddleWildcardModule);
    await app.init();

    for (const path of ['/abcd', '/ab123cd', '/ab/foo/cd']) {
      await request(app.getHttpServer()).get(path).expect(200).expect('This route uses a named middle wildcard');
    }
  });
});
