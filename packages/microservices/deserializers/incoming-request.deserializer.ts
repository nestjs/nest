import {
  ConsumerDeserializer,
  IncomingEvent,
  IncomingRequest,
} from '../interfaces/index.js';
import { isUndefined } from '@nestjs/common/internal';

/**
 * The keys a Nest request/event packet can carry (`ReadPacket` & `PacketId`).
 */
const ENVELOPE_KEYS = new Set(['id', 'pattern', 'data', 'metadata']);

/**
 * @publicApi
 */
export class IncomingRequestDeserializer implements ConsumerDeserializer {
  deserialize(
    value: any,
    options?: Record<string, any>,
  ):
    IncomingRequest | IncomingEvent | Promise<IncomingRequest | IncomingEvent> {
    return this.isExternal(value) ? this.mapToSchema(value, options) : value;
  }

  isExternal(value: any): boolean {
    if (!value || typeof value !== 'object') {
      return true;
    }
    if (!isUndefined((value as IncomingRequest).pattern)) {
      return false;
    }
    return (
      isUndefined((value as IncomingRequest).data) ||
      Object.keys(value).some(key => !ENVELOPE_KEYS.has(key))
    );
  }

  mapToSchema(
    value: any,
    options?: Record<string, any>,
  ): IncomingRequest | IncomingEvent {
    if (!options) {
      return {
        pattern: undefined,
        data: undefined,
      };
    }
    return {
      pattern: options.channel,
      data: value,
    };
  }
}
