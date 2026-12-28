import { Test } from '@nestjs/testing';

import {
  Controller,
  forwardRef,
  Inject,
  Injectable,
  Module,
} from '@nestjs/common';

class B {}

const ALIAS = 'ALIAS';

@Injectable()
class Third {
  constructor(@Inject(ALIAS) first: object) {}
}

@Injectable()
class Second {
  constructor(third: Third) {}
}

@Injectable()
class First {
  constructor(second: Second) {}
}

@Injectable()
class A {
  constructor(b: B) {}
}

@Injectable()
class BImpl {
  constructor(a: A) {}
}

@Controller()
class AppController {
  constructor(a: A) {}
}

@Module({
  imports: [],
  controllers: [AppController],
  providers: [A, { provide: B, useClass: BImpl }],
})
export class AppModule {}

describe('Circular custom providers', () => {
  it('should throw an exception (useClass + regular provider)', async () => {
    const builder = Test.createTestingModule({
      imports: [AppModule],
    });
    await expect(builder.compile()).rejects.toThrow(
      'A circular dependency has been detected inside "A". Please, make sure that each side of a bidirectional relationships are decorated with "forwardRef()". Note that circular relationships between custom providers (e.g., factories) are not supported since functions cannot be called more than once.',
    );
  });

  it('should throw an exception (2 factories)', async () => {
    const builder = Test.createTestingModule({
      providers: [
        { provide: 'ABC', useFactory: () => ({}), inject: ['DEF'] },
        { provide: 'DEF', useFactory: () => ({}), inject: ['ABC'] },
      ],
    });
    await expect(builder.compile()).rejects.toThrow(
      'A circular dependency has been detected inside "ABC"',
    );
  });

  it('should throw an exception (3 factories)', async () => {
    const builder = Test.createTestingModule({
      providers: [
        { provide: 'ABC', useFactory: () => ({}), inject: ['DEF'] },
        { provide: 'DEF', useFactory: () => ({}), inject: ['GHI'] },
        { provide: 'GHI', useFactory: () => ({}), inject: ['ABC'] },
      ],
    });
    await expect(builder.compile()).rejects.toThrow(
      'A circular dependency has been detected inside "ABC"',
    );
  });

  it('should throw an exception (3 classes closed by a useExisting alias)', async () => {
    const builder = Test.createTestingModule({
      providers: [First, Second, Third, { provide: ALIAS, useExisting: First }],
    });
    await expect(builder.compile()).rejects.toThrow(
      'A circular dependency has been detected',
    );
  });

  it('should not throw when two providers share a dependency', async () => {
    const builder = Test.createTestingModule({
      providers: [
        { provide: 'TOP', useFactory: () => ({}), inject: ['LEFT', 'RIGHT'] },
        { provide: 'LEFT', useFactory: () => ({}), inject: ['BOTTOM'] },
        { provide: 'RIGHT', useFactory: () => ({}), inject: ['BOTTOM'] },
        { provide: 'BOTTOM', useFactory: () => ({}) },
      ],
    });
    await expect(builder.compile()).resolves.toBeDefined();
  });

  describe('when a factory injects a forward reference', () => {
    const DATABASE = {
      provide: 'DATABASE',
      useFactory: () =>
        new Promise(resolve => setImmediate(() => resolve({ name: 'db' }))),
    };

    @Injectable()
    class UsersService {
      constructor(
        @Inject('DATABASE') readonly database: unknown,
        @Inject(forwardRef(() => 'MAILER')) readonly mailer: unknown,
      ) {}
    }

    it('should inject its result into the class it depends on', async () => {
      const module = await Test.createTestingModule({
        providers: [
          DATABASE,
          UsersService,
          {
            provide: 'MAILER',
            useFactory: (users: UsersService) => ({ users }),
            inject: [forwardRef(() => UsersService)],
          },
        ],
      }).compile();

      const usersService = module.get(UsersService);
      expect(module.get('MAILER').users).toBe(usersService);
      expect(usersService.mailer).toBe(module.get('MAILER'));
    });

    it('should inject its result when there is no cycle', async () => {
      const module = await Test.createTestingModule({
        providers: [
          DATABASE,
          {
            provide: 'MAILER',
            useFactory: (database: unknown) => ({ database }),
            inject: [forwardRef(() => 'DATABASE')],
          },
          {
            provide: 'NEWSLETTER',
            useFactory: (mailer: unknown) => ({ mailer }),
            inject: ['MAILER'],
          },
        ],
      }).compile();

      expect(module.get('NEWSLETTER').mailer).toBe(module.get('MAILER'));
    });

    it('should not wait for each other when the class injects it as a property', async () => {
      @Injectable()
      class OrdersService {
        @Inject(forwardRef(() => 'MAILER')) readonly mailer: unknown;

        constructor(@Inject('DATABASE') readonly database: unknown) {}
      }

      const builder = Test.createTestingModule({
        providers: [
          DATABASE,
          OrdersService,
          {
            provide: 'MAILER',
            useFactory: (orders: OrdersService) => ({ orders }),
            inject: [forwardRef(() => OrdersService)],
          },
        ],
      });
      await expect(builder.compile()).resolves.toBeDefined();
    });

    it('should throw an exception (2 factories)', async () => {
      const builder = Test.createTestingModule({
        providers: [
          {
            provide: 'ABC',
            useFactory: () => ({}),
            inject: [forwardRef(() => 'DEF')],
          },
          {
            provide: 'DEF',
            useFactory: () => ({}),
            inject: [forwardRef(() => 'ABC')],
          },
        ],
      });
      await expect(builder.compile()).rejects.toThrow(
        'A circular dependency has been detected inside "ABC"',
      );
    });
  });
});
