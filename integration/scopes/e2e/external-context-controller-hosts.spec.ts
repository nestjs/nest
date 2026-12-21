import {
  CanActivate,
  Controller,
  ForbiddenException,
  Injectable,
  Module,
  Scope,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ENTRY_PROVIDER_WATERMARK } from '@nestjs/common/constants.js';
import { APP_GUARD } from '@nestjs/core';
import { ExternalContextCreator } from '@nestjs/core/helpers/external-context-creator.js';
import { Test, TestingModule } from '@nestjs/testing';

@Injectable()
class DenyGuard implements CanActivate {
  canActivate() {
    return false;
  }
}

@Injectable({ scope: Scope.TRANSIENT })
class TransientDenyGuard implements CanActivate {
  private readonly allowed = false;
  canActivate = () => this.allowed;
}

@Controller()
class PayrollController {
  @UseGuards(DenyGuard)
  secret() {
    return 'secret';
  }

  @UseGuards(TransientDenyGuard)
  report() {
    return 'report';
  }
}

@Module({ controllers: [PayrollController] })
class PayrollModule {}

describe('ExternalContextCreator with a controller as the host', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [PayrollModule],
    }).compile();
    await moduleRef.init();
  });

  afterAll(() => moduleRef.close());

  it('should apply the guards bound to the controller method', async () => {
    const controller = moduleRef.get(PayrollController);
    const handler = moduleRef
      .get(ExternalContextCreator)
      .create(controller, controller.secret, 'secret');

    await expect(handler()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('should apply the transient guards built for the controller', async () => {
    const controller = moduleRef.get(PayrollController);
    const handler = moduleRef
      .get(ExternalContextCreator)
      .create(controller, controller.report, 'report');

    await expect(handler()).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('ExternalContextCreator with a plain provider as the host', () => {
  @Injectable()
  class Handlers {
    run() {
      return 'run';
    }
  }

  const createHandler = async (scope: Scope) => {
    @Injectable({ scope })
    class GlobalDenyGuard implements CanActivate {
      canActivate() {
        return false;
      }
    }
    const moduleRef = await Test.createTestingModule({
      providers: [Handlers, { provide: APP_GUARD, useClass: GlobalDenyGuard }],
    }).compile();
    await moduleRef.init();
    const handlers = moduleRef.get(Handlers);
    return {
      moduleRef,
      handler: moduleRef
        .get(ExternalContextCreator)
        .create(handlers, handlers.run, 'run'),
    };
  };

  it('should apply default-scoped global guards', async () => {
    const { moduleRef, handler } = await createHandler(Scope.DEFAULT);

    await expect(handler()).rejects.toBeInstanceOf(ForbiddenException);
    await moduleRef.close();
  });

  // Scoped global enhancers are attached to controllers, gateways and entry
  // providers only, so a plain provider host gets the default-scoped ones
  it.each([Scope.REQUEST, Scope.TRANSIENT])(
    'should not apply global guards of scope %s',
    async scope => {
      const { moduleRef, handler } = await createHandler(scope);

      await expect(handler()).resolves.toBe('run');
      await moduleRef.close();
    },
  );
});

describe('ExternalContextCreator with an aliased entry provider as the host', () => {
  @SetMetadata(ENTRY_PROVIDER_WATERMARK, true)
  abstract class BaseResolver {}

  @SetMetadata(ENTRY_PROVIDER_WATERMARK, true)
  @Injectable()
  class OrdersResolver extends BaseResolver {
    @UseGuards(TransientDenyGuard)
    orders() {
      return 'orders';
    }
  }

  it('should apply the transient guards built for the provider, not its alias', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: BaseResolver, useExisting: OrdersResolver },
        OrdersResolver,
      ],
    }).compile();
    await moduleRef.init();
    const resolver = moduleRef.get(OrdersResolver);
    const handler = moduleRef
      .get(ExternalContextCreator)
      .create(resolver, resolver.orders, 'orders');

    await expect(handler()).rejects.toBeInstanceOf(ForbiddenException);
    await moduleRef.close();
  });
});
