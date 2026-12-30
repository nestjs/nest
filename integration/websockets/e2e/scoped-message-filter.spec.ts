import {
  type ArgumentsHost,
  CanActivate,
  Catch,
  ExceptionFilter,
  Inject,
  Injectable,
  INestApplication,
  Provider,
  Scope,
  UseFilters,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, REQUEST } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsException,
} from '@nestjs/websockets';
import { once } from 'events';
import WebSocket from 'ws';

// Fails to resolve for every client, before any message handler runs
@Injectable({ scope: Scope.REQUEST })
class CurrentUser {
  readonly name: string;

  constructor() {
    throw new WsException('Unauthorized');
  }
}

@Injectable({ scope: Scope.REQUEST })
class Session {
  constructor(@Inject(REQUEST) private readonly client: WebSocket) {}

  end(reason: string) {
    this.client.close(4401, reason);
  }
}

@Catch(WsException)
@Injectable({ scope: Scope.REQUEST })
class EndSessionFilter implements ExceptionFilter {
  constructor(@Inject(Session) private readonly session: Session) {}

  catch(exception: WsException) {
    this.session.end(exception.message);
  }
}

@Injectable()
class AuditLog {
  readonly entries: string[] = [];
}

@Catch(WsException)
@Injectable({ scope: Scope.TRANSIENT })
class AuditFilter implements ExceptionFilter {
  constructor(@Inject(AuditLog) private readonly auditLog: AuditLog) {}

  catch(exception: WsException, host: ArgumentsHost) {
    this.auditLog.entries.push(exception.message);
    host.switchToWs().getClient<WebSocket>().close(4401, exception.message);
  }
}

// Depends on what fails to resolve, so it cannot be created either
@Catch(WsException)
@Injectable({ scope: Scope.REQUEST })
class DependentFilter implements ExceptionFilter {
  constructor(@Inject(CurrentUser) private readonly user: CurrentUser) {}

  catch(_exception: WsException, host: ArgumentsHost) {
    host.switchToWs().getClient<WebSocket>().close(4401, this.user.name);
  }
}

@WebSocketGateway()
class UserGateway {
  constructor(@Inject(CurrentUser) readonly user: CurrentUser) {}

  @SubscribeMessage('ping')
  ping() {
    return { event: 'pong' };
  }
}

@UseFilters(EndSessionFilter)
@WebSocketGateway()
class ClassFilterGateway extends UserGateway {}

@WebSocketGateway()
class MethodFilterGateway {
  constructor(@Inject(CurrentUser) readonly user: CurrentUser) {}

  handleConnection() {}

  @UseFilters(EndSessionFilter)
  @SubscribeMessage('ping')
  ping() {
    return { event: 'pong' };
  }
}

@Catch(WsException)
class UnscopedFilter implements ExceptionFilter {
  catch(exception: WsException, host: ArgumentsHost) {
    host.switchToWs().getClient<WebSocket>().close(4401, exception.message);
  }
}

@UseFilters(UnscopedFilter)
@WebSocketGateway()
class UnscopedFilterGateway extends UserGateway {}

@UseFilters(DependentFilter)
@WebSocketGateway()
class DependentFilterGateway extends UserGateway {}

@UseFilters(AuditFilter)
@WebSocketGateway()
class DefaultScopedGateway {
  @SubscribeMessage('ping')
  ping() {
    return { event: 'pong' };
  }
}

@Injectable({ scope: Scope.REQUEST })
class UserGuard implements CanActivate {
  constructor(@Inject(CurrentUser) readonly user: CurrentUser) {}

  canActivate() {
    return true;
  }
}

@Catch()
@Injectable({ scope: Scope.REQUEST })
class GlobalFilter implements ExceptionFilter {
  static created = 0;

  constructor() {
    GlobalFilter.created++;
  }

  catch() {}
}

describe('WebSocketGateway request scope - message resolution errors', () => {
  let app: INestApplication;
  let client: WebSocket;

  async function connect(...providers: Provider[]) {
    const testingModule = await Test.createTestingModule({
      providers: [CurrentUser, Session, ...providers],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new WsAdapter(app) as any);
    await app.listen(0, '127.0.0.1');
    client = new WebSocket((await app.getUrl()).replace('http', 'ws'));
    await once(client, 'open');
  }

  const signal = () => AbortSignal.timeout(5000);

  async function pingUntilClosed() {
    const closed = once(client, 'close', { signal: signal() });
    client.send(JSON.stringify({ event: 'ping' }));
    const [code, reason] = await closed;
    return [code, reason.toString()];
  }

  async function pingUntilAnswered() {
    const answered = once(client, 'message', { signal: signal() });
    client.send(JSON.stringify({ event: 'ping' }));
    const [message] = await answered;
    return JSON.parse(message.toString());
  }

  const defaultAnswer = {
    event: 'exception',
    data: {
      status: 'error',
      message: 'Unauthorized',
      cause: { pattern: 'ping' },
    },
  };

  afterEach(async () => {
    client?.terminate();
    await app?.close();
  });

  it('should run a request-scoped filter of the gateway', async () => {
    await connect(ClassFilterGateway);

    expect(await pingUntilClosed()).toEqual([4401, 'Unauthorized']);
  });

  it('should run a request-scoped filter of the message handler', async () => {
    await connect(MethodFilterGateway);

    expect(await pingUntilClosed()).toEqual([4401, 'Unauthorized']);
  });

  it('should still run a filter without a scope', async () => {
    await connect(UnscopedFilterGateway);

    expect(await pingUntilClosed()).toEqual([4401, 'Unauthorized']);
  });

  it('should run a transient filter of a default-scoped gateway when a global guard fails to resolve', async () => {
    await connect(DefaultScopedGateway, AuditLog, {
      provide: APP_GUARD,
      useClass: UserGuard,
    });

    expect(await pingUntilClosed()).toEqual([4401, 'Unauthorized']);
    expect(app.get(AuditLog).entries).toEqual(['Unauthorized']);
  });

  it('should leave the error to the default filter when the filter fails to resolve too', async () => {
    await connect(DependentFilterGateway);

    expect(await pingUntilAnswered()).toEqual(defaultAnswer);
  });

  it('should not create a request-scoped global filter, which gateways do not use', async () => {
    GlobalFilter.created = 0;
    await connect(UserGateway, {
      provide: APP_FILTER,
      useClass: GlobalFilter,
    });

    expect(await pingUntilAnswered()).toEqual(defaultAnswer);
    expect(GlobalFilter.created).toBe(0);
  });
});
