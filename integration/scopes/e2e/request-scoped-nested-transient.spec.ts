import { Injectable, Scope } from '@nestjs/common';
import { ContextIdFactory } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';

@Injectable({ scope: Scope.TRANSIENT })
class Helper {
  public owner?: string;
}

@Injectable({ scope: Scope.TRANSIENT })
class FirstService {
  constructor(public readonly helper: Helper) {
    helper.owner = 'FirstService';
  }
}

@Injectable({ scope: Scope.TRANSIENT })
class SecondService {
  constructor(public readonly helper: Helper) {
    helper.owner = 'SecondService';
  }
}

@Injectable({ scope: Scope.REQUEST })
class RequestConsumer {
  constructor(
    public readonly first: FirstService,
    public readonly second: SecondService,
    public readonly helper: Helper,
  ) {}
}

@Injectable()
class StaticConsumer {
  constructor(
    public readonly first: FirstService,
    public readonly second: SecondService,
    public readonly helper: Helper,
  ) {}
}

describe('Nested transient providers of a request-scoped consumer', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        Helper,
        FirstService,
        SecondService,
        RequestConsumer,
        StaticConsumer,
      ],
    }).compile();
  });

  afterAll(() => moduleRef.close());

  const expectOwnInstances = (consumer: StaticConsumer | RequestConsumer) => {
    expect(consumer.first.helper).not.toBe(consumer.second.helper);
    expect(consumer.first.helper).not.toBe(consumer.helper);
    expect(consumer.second.helper).not.toBe(consumer.helper);
    expect(consumer.first.helper.owner).toBe('FirstService');
    expect(consumer.second.helper.owner).toBe('SecondService');
  };

  it('should give each transient consumer its own instance in the static context', () => {
    expectOwnInstances(moduleRef.get(StaticConsumer));
  });

  it('should give each transient consumer its own instance in a request', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const consumer = await moduleRef.resolve(
        RequestConsumer,
        ContextIdFactory.create(),
      );
      expectOwnInstances(consumer);
    }
  });
});
