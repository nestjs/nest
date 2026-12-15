import { MaxKafkaHeadersExceededException } from '../errors/max-kafka-headers-exceeded.exception.js';
import { Serializer } from '../interfaces/serializer.interface.js';
import {
  isFunction,
  isNil,
  isObject,
  isPlainObject,
  isString,
  isUndefined,
} from '@nestjs/common/internal';

// kafkajs encodes each value of the headers (a repeated header has several)
// as a header of its own, at about 1 kB apiece
const MAX_HEADER_VALUES = 10_000;

// The fields of a Kafka message. An object with any other property of its own
// is data: an object that an application forwards (`{ ...body, user }`) does
// not become a message because the sender of the body added a "value" to it.
const KAFKA_MESSAGE_FIELDS = [
  'key',
  'value',
  'headers',
  'partition',
  'timestamp',
];

// On @platformatic/kafka, offsets and timestamps are bigint values, which
// JSON.stringify() rejects, so a payload that carries one gets it as a
// decimal string. A replacer slows down every call, so it only serves the
// payloads that need it.
const stringifyAllowingBigInt = (value: unknown): string => {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(value, (_key, nested: unknown) =>
      typeof nested === 'bigint' ? nested.toString() : nested,
    );
  }
};

export interface KafkaRequest<T = any> {
  key: Buffer | string | null;
  value: T;
  headers: Record<string, any>;
}

/**
 * @publicApi
 */
export class KafkaRequestSerializer implements Serializer<
  any,
  KafkaRequest | Promise<KafkaRequest>
> {
  serialize(value: any): any {
    const isNotKafkaMessage =
      isNil(value) ||
      !isObject(value) ||
      (!('key' in value) && !('value' in value)) ||
      Object.keys(value).some(field => !KAFKA_MESSAGE_FIELDS.includes(field));

    // Serialize a copy, headers included: ClientKafka and ServerKafka write
    // correlation metadata into the returned headers, and the caller's record
    // may be frozen, reused or sent concurrently.
    const record = (isNotKafkaMessage ? { value } : value) as KafkaRequest;
    // Spreading a string or an array (as an echo handler may return them)
    // would turn each of its characters or items into a header
    const headers =
      isObject(record.headers) && !Array.isArray(record.headers)
        ? record.headers
        : {};
    let headerValues = 0;
    for (const headerValue of Object.values(headers)) {
      headerValues += Array.isArray(headerValue) ? headerValue.length : 1;
    }
    if (headerValues > MAX_HEADER_VALUES) {
      throw new MaxKafkaHeadersExceededException(
        headerValues,
        MAX_HEADER_VALUES,
      );
    }
    const request: KafkaRequest & { partition?: unknown; timestamp?: unknown } =
      { ...record, headers: { ...headers } };
    // kafkajs takes the partition and the timestamp as numbers and turns an
    // array into text every time it uses one, which for a deeply nested array
    // keeps the event loop busy. Neither is ever an array, so one is left out,
    // as headers of the wrong type are.
    if (Array.isArray(request.partition)) {
      delete request.partition;
    }
    if (Array.isArray(request.timestamp)) {
      delete request.timestamp;
    }

    request.value = this.encode(request.value);
    if (!isNil(request.key)) {
      request.key = this.encode(request.key);
    }
    return request;
  }

  public encode(value: any): Buffer | string | null {
    const isObjectOrArray =
      !isNil(value) && !isString(value) && !Buffer.isBuffer(value);

    if (isObjectOrArray) {
      if (
        isPlainObject(value) ||
        Array.isArray(value) ||
        // No "toString" to call, as for a body Fastify parses from a form
        !isFunction(value.toString) ||
        value.toString == Object.prototype.toString // Prevent default [object Object] behavior
      ) {
        return stringifyAllowingBigInt(value);
      }
      const json = isFunction(value.toJSON) ? value.toJSON('') : undefined;
      return isObject(json) ? stringifyAllowingBigInt(json) : value.toString();
    } else if (isUndefined(value)) {
      return null;
    }
    return value;
  }
}
