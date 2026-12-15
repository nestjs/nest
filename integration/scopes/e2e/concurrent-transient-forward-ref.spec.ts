import { forwardRef, Inject, Injectable, Scope } from '@nestjs/common';
import { ContextIdFactory } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';

// `Sessions` and `Accounts` refer to each other. The transient `Audit` takes
// `Sessions` as a property and is injected into `Accounts`, and `Dashboard`
// injects `Audit` before `Accounts`.
@Injectable({ scope: Scope.REQUEST })
class Sessions {
  constructor(
    @Inject(forwardRef(() => Accounts)) public readonly accounts: any,
  ) {}
}

@Injectable({ scope: Scope.TRANSIENT })
class Audit {
  @Inject(forwardRef(() => Sessions))
  public readonly sessions: Sessions;
}

@Injectable()
class Accounts {
  constructor(
    @Inject(forwardRef(() => Sessions)) public readonly sessions: Sessions,
    @Inject(forwardRef(() => Audit)) public readonly audit: Audit,
  ) {}
}

@Injectable({ scope: Scope.REQUEST })
class Dashboard {
  constructor(
    @Inject(forwardRef(() => Audit)) public readonly audit: Audit,
    @Inject(forwardRef(() => Accounts)) public readonly accounts: Accounts,
  ) {}
}

describe('Transient providers in a forward-referenced graph', () => {
  let moduleRef: TestingModule;

  beforeEach(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [Sessions, Audit, Accounts, Dashboard],
    }).compile();
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('should resolve the graph for one context', async () => {
    const dashboard = await moduleRef.resolve(
      Dashboard,
      ContextIdFactory.create(),
    );

    expect(dashboard.audit.sessions).toBeInstanceOf(Sessions);
    expect(dashboard.accounts).toBeInstanceOf(Accounts);
  });

  it('should resolve the graph for several contexts at the same time', async () => {
    const dashboards = await Promise.all(
      Array.from({ length: 4 }, () =>
        moduleRef.resolve(Dashboard, ContextIdFactory.create()),
      ),
    );

    for (const dashboard of dashboards) {
      expect(dashboard.audit.sessions).toBeInstanceOf(Sessions);
      expect(dashboard.accounts).toBeInstanceOf(Accounts);
    }
    expect(new Set(dashboards.map(({ audit }) => audit.sessions)).size).toBe(4);
  });
});
