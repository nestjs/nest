import { Controller, Get, Headers, HostParam, Ip, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';

@Controller()
class RequestContextFixtureController {
  // 通过参数名读取请求头中的追踪 ID。
  @Get('context/headers')
  getTraceId(@Headers('x-trace-id') traceId: string | string[] | undefined): {
    traceId: string | string[] | undefined;
  } {
    return { traceId };
  }

  // 从完整请求头对象中选出追踪 ID，供无 key 的 @Headers() 用例验证。
  @Get('context/all-headers')
  getAllHeaders(@Headers() headers: Record<string, string | string[] | undefined>): {
    traceId: string | string[] | undefined;
  } {
    return { traceId: headers['x-trace-id'] };
  }

  // 将框架注入的客户端 IP 返回给测试断言。
  @Get('context/ip')
  getClientIp(@Ip() ip: string): { ip: string } {
    return { ip };
  }
}

// 该模块只注册 Header 和 IP 用例使用的控制器。
@Module({
  controllers: [RequestContextFixtureController],
})
class RequestContextFixtureModule {}

@Controller({ host: ':account.example.com' })
class HostRoutingFixtureController {
  // 该处理方法只有在请求 Host 符合动态 account 模式时才会匹配。
  @Get('context/host-route')
  getHostRoute(): { matched: boolean } {
    return { matched: true };
  }

  // 从已匹配 Host 中提取 account 参数。
  @Get('context/host-param')
  getHostParam(@HostParam('account') account: string): { account: string } {
    return { account };
  }

  // 不传参数名时返回完整的 Host 动态参数集合。
  @Get('context/all-host-params')
  getAllHostParams(@HostParam() hosts: Record<string, string>): {
    hosts: Record<string, string>;
  } {
    return { hosts };
  }
}

// 将 Host 路由及 Host 参数用例放入独立测试模块。
@Module({
  controllers: [HostRoutingFixtureController],
})
class HostRoutingFixtureModule {}

describe('请求上下文：请求头与客户端 IP（@Headers、@Ip）', () => {
  // 按名称提取单个请求头。
  it('指定请求头名称时，@Headers("x-trace-id") 会提取对应的头信息', async () => {
    const app = await NestFactory.create(RequestContextFixtureModule);
    await app.init();

    await request(app.getHttpServer()).get('/context/headers').set('x-trace-id', 'trace-123').expect(200).expect({
      traceId: 'trace-123',
    });
  });

  // 不传名称时，@Headers() 注入完整请求头对象。
  it('不指定名称时，@Headers() 会拿到包含所有请求头的对象', async () => {
    const app = await NestFactory.create(RequestContextFixtureModule);
    await app.init();

    await request(app.getHttpServer()).get('/context/all-headers').set('x-trace-id', 'trace-123').expect(200).expect({
      traceId: 'trace-123',
    });
  });

  // @Ip() 注入底层请求对象识别出的客户端 IP。
  it('能通过 @Ip() 拿到非空的客户端 IP 地址字符串', async () => {
    const app = await NestFactory.create(RequestContextFixtureModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/context/ip')
      .expect(200)
      .expect((response) => {
        expect(response.body.ip).toEqual(expect.any(String));
        expect(response.body.ip.length).toBeGreaterThan(0);
      });
  });
});

describe('请求上下文：Host 域名路由匹配前提', () => {
  // Host 路由除了 URL 路径外，还必须匹配请求的 Host 头。
  it('只有请求 Host 符合域名规则时才命中路由，不匹配则返回 404', async () => {
    const app = await NestFactory.create(HostRoutingFixtureModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/context/host-route')
      .set('host', 'tenant.example.com')
      .expect(200)
      .expect({ matched: true });

    await request(app.getHttpServer()).get('/context/host-route').set('host', 'other.example.net').expect(404);
  });
});

describe('请求上下文：提取 Host 动态参数（@HostParam）', () => {
  // 从匹配的 Host 名称中提取动态部分 account。
  it('指定参数名时，@HostParam("account") 会提取出子域名里的 account 值', async () => {
    const app = await NestFactory.create(HostRoutingFixtureModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/context/host-param')
      .set('host', 'tenant.example.com')
      .expect(200)
      .expect({ account: 'tenant' });
  });

  // 不指定参数名时，@HostParam() 注入全部 Host 动态参数。
  it('不指定参数名时，@HostParam() 会返回包含所有 Host 动态参数的对象', async () => {
    const app = await NestFactory.create(HostRoutingFixtureModule);
    await app.init();

    await request(app.getHttpServer())
      .get('/context/all-host-params')
      .set('host', 'tenant.example.com')
      .expect(200)
      .expect({ hosts: { account: 'tenant' } });
  });
});
