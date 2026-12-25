import { applyDecorators, SetMetadata } from '@nestjs/common';
import { PATTERN_METADATA } from '../../constants.js';
import { KafkaContext } from '../../ctx-host/kafka.context.js';
import { Ctx } from '../../decorators/ctx.decorator.js';
import {
  EventDataMethodDecorator,
  EventPattern,
} from '../../decorators/event-pattern.decorator.js';
import { Payload } from '../../decorators/payload.decorator.js';
import { Transport } from '../../enums/transport.enum.js';

describe('@EventPattern public types', () => {
  type Events = {
    'user.created': { id: number };
    'order.paid': { total: string };
  };

  it('should return a method decorator for a pattern without an event map', () => {
    expectTypeOf(EventPattern('user.created')).toEqualTypeOf<MethodDecorator>();
    expectTypeOf(
      EventPattern('user.created', Transport.KAFKA),
    ).toEqualTypeOf<MethodDecorator>();
    expectTypeOf(
      EventPattern('user.created', { queue: 'users' }),
    ).toEqualTypeOf<MethodDecorator>();
    expectTypeOf(
      EventPattern('user.created', Transport.NATS, { queue: 'users' }),
    ).toEqualTypeOf<MethodDecorator>();
    expectTypeOf(EventPattern(1)).toEqualTypeOf<MethodDecorator>();
    expectTypeOf(
      EventPattern({ cmd: 'created' }),
    ).toEqualTypeOf<MethodDecorator>();
  });

  it('should compose a pattern without an event map with other decorators', () => {
    const UserEvent = (topic: string): MethodDecorator =>
      EventPattern(topic, Transport.KAFKA);
    const AuditedEvent = (topic: string) =>
      applyDecorators(EventPattern(topic), SetMetadata('audited', true));

    class UsersController {
      @UserEvent('user.created')
      created(@Payload() data: { id: number }, @Ctx() context: KafkaContext) {}

      @AuditedEvent('user.removed')
      removed(@Payload() data: { id: number }, @Ctx() context: KafkaContext) {}
    }

    expect(
      Reflect.getMetadata(PATTERN_METADATA, UsersController.prototype.created),
    ).toEqual(['user.created']);
    expect(
      Reflect.getMetadata(PATTERN_METADATA, UsersController.prototype.removed),
    ).toEqual(['user.removed']);
    expect(
      Reflect.getMetadata('audited', UsersController.prototype.removed),
    ).toBe(true);
  });

  it('should keep the signature without an event map as the one type helpers resolve to', () => {
    expectTypeOf<
      ReturnType<typeof EventPattern>
    >().toEqualTypeOf<MethodDecorator>();

    const TracedEvent = (...args: Parameters<typeof EventPattern>) =>
      applyDecorators(EventPattern(...args), SetMetadata('traced', true));

    class UsersController {
      @TracedEvent('user.created')
      created(@Payload() data: { id: number }, @Ctx() context: KafkaContext) {}

      @TracedEvent('user.removed', Transport.KAFKA)
      removed(@Payload() data: { id: number }, @Ctx() context: KafkaContext) {}
    }

    expect(
      Reflect.getMetadata(PATTERN_METADATA, UsersController.prototype.created),
    ).toEqual(['user.created']);
    expect(
      Reflect.getMetadata(PATTERN_METADATA, UsersController.prototype.removed),
    ).toEqual(['user.removed']);
  });

  it('should still check a handler against an event map given explicitly', () => {
    expectTypeOf(EventPattern<Events>('user.created')).toEqualTypeOf<
      EventDataMethodDecorator<Events, keyof Events>
    >();

    class UsersController {
      @EventPattern<Events>('user.created')
      created(data: { id: number }) {}

      @EventPattern<Events>('order.paid', Transport.KAFKA)
      paid(data: { total: string }) {}

      // @ts-expect-error -- no event of the map has such a payload
      @EventPattern<Events>('user.created')
      mismatch(data: { id: string }) {}

      // @ts-expect-error -- "user.removed" is not a topic of the map
      @EventPattern<Events>('user.removed')
      unknownTopic(data: { id: number }) {}
    }

    expect(
      Reflect.getMetadata(PATTERN_METADATA, UsersController.prototype.created),
    ).toEqual(['user.created']);
  });
});
