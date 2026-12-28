import { isNil, isNumber, isObject, isSymbol } from '@nestjs/common/internal';
import {
  PATTERN_EXTRAS_METADATA,
  PATTERN_HANDLER_METADATA,
  PATTERN_METADATA,
  TRANSPORT_METADATA,
} from '../constants.js';
import type { Transport } from '../enums/index.js';
import type { PatternHandler } from '../enums/pattern-handler.enum.js';
import {
  InvalidGrpcDecoratorException,
  type RpcDecoratorMetadata,
} from '../errors/invalid-grpc-message-decorator.exception.js';

export function createPatternDecorator<T>(
  handlerType: PatternHandler,
  metadata?: T,
  transportOrExtras?: Transport | symbol | Record<string, any>,
  maybeExtras?: Record<string, any>,
  wrapError = false,
): MethodDecorator {
  const isTransportOnly =
    (isNumber(transportOrExtras) || isSymbol(transportOrExtras)) &&
    isNil(maybeExtras);
  const isExtrasOnly = isObject(transportOrExtras) && isNil(maybeExtras);
  const transport = isExtrasOnly
    ? undefined
    : (transportOrExtras as Transport | symbol);
  const extras = isTransportOnly
    ? undefined
    : isExtrasOnly
      ? transportOrExtras
      : maybeExtras;

  return (_target, _key, descriptor: PropertyDescriptor) => {
    try {
      const targetFn = descriptor.value;
      Reflect.defineMetadata(
        PATTERN_METADATA,
        ([] as any[]).concat(metadata),
        targetFn,
      );
      Reflect.defineMetadata(PATTERN_HANDLER_METADATA, handlerType, targetFn);
      Reflect.defineMetadata(TRANSPORT_METADATA, transport, targetFn);
      Reflect.defineMetadata(
        PATTERN_EXTRAS_METADATA,
        {
          ...Reflect.getMetadata(PATTERN_EXTRAS_METADATA, targetFn),
          ...extras,
        },
        targetFn,
      );
      return descriptor;
    } catch (err) {
      if (wrapError) {
        throw new InvalidGrpcDecoratorException(
          metadata as RpcDecoratorMetadata,
        );
      }
      throw err;
    }
  };
}
