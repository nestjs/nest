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
    const hasPattern = !isUndefined((value as IncomingRequest).pattern);
    const hasData = !isUndefined((value as IncomingRequest).data);
    // A foreign payload can have a `pattern` or a `data` field of its own.
    // With keys a Nest packet never sets, it is a packet only when it has
    // both a pattern and data.
    if (Object.keys(value).some(key => !ENVELOPE_KEYS.has(key))) {
      return !hasPattern || !hasData;
    }
    return !hasPattern && !hasData;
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
