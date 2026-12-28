import { Transport } from '../enums/index.js';
import { PatternHandler } from '../enums/pattern-handler.enum.js';
import { createPatternDecorator } from './pattern-metadata.util.js';

export type EventDataMethodDecorator<
  TEventTypes extends Record<string, any>,
  TKey extends keyof TEventTypes,
> = (
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<
    (data: TEventTypes[TKey], ...args: unknown[]) => any
  >,
) => void;

/**
 * Subscribes to incoming events which fulfils chosen pattern.
 *
 * @publicApi
 */
export const EventPattern: {
  <T = string>(metadata?: T): MethodDecorator;
  <T = string>(metadata?: T, transport?: Transport | symbol): MethodDecorator;
  <T = string>(metadata?: T, extras?: Record<string, any>): MethodDecorator;
  <T = string>(
    metadata?: T,
    transport?: Transport | symbol,
    extras?: Record<string, any>,
  ): MethodDecorator;
  // The event-map overloads follow the untyped ones, so they apply only when
  // a map is passed explicitly ("@EventPattern<Events>('created')"). Listed
  // first, they also match a plain topic, which then no longer returns a
  // "MethodDecorator".
  <TEventTypes extends Record<string, any>>(
    topic: keyof TEventTypes,
  ): EventDataMethodDecorator<TEventTypes, typeof topic>;
  <TEventTypes extends Record<string, any>>(
    topic: keyof TEventTypes,
    transport: Transport | symbol,
  ): EventDataMethodDecorator<TEventTypes, typeof topic>;
  <TEventTypes extends Record<string, any>>(
    topic: keyof TEventTypes,
    extras: Record<string, any>,
  ): EventDataMethodDecorator<TEventTypes, typeof topic>;
  <TEventTypes extends Record<string, any>>(
    topic: keyof TEventTypes,
    transport: Transport | symbol,
    extras: Record<string, any>,
  ): EventDataMethodDecorator<TEventTypes, typeof topic>;
  // Repeated as the last overload, the one that "Parameters<typeof EventPattern>"
  // and "ReturnType<typeof EventPattern>" resolve to.
  <T = string>(
    metadata?: T,
    transport?: Transport | symbol,
    extras?: Record<string, any>,
  ): MethodDecorator;
} = <T = string>(
  metadata?: T,
  transportOrExtras?: Transport | symbol | Record<string, any>,
  maybeExtras?: Record<string, any>,
): MethodDecorator =>
  createPatternDecorator(
    PatternHandler.EVENT,
    metadata,
    transportOrExtras,
    maybeExtras,
  );
