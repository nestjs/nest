import { KafkaHeaders } from '../../enums/kafka-headers.enum.js';
import { MaxKafkaHeadersExceededException } from '../../errors/max-kafka-headers-exceeded.exception.js';
import { KafkaParser } from '../../helpers/kafka-parser.js';
import { KafkaRequestSerializer } from '../../serializers/kafka-request.serializer.js';

describe('KafkaRequestSerializer', () => {
  let instance: KafkaRequestSerializer;
  beforeEach(() => {
    instance = new KafkaRequestSerializer();
  });
  describe('serialize', () => {
    it('undefined', async () => {
      expect(await instance.serialize(undefined)).toEqual({
        headers: {},
        value: null,
      });
    });

    it('null', async () => {
      expect(await instance.serialize(null)).toEqual({
        headers: {},
        value: null,
      });
    });

    it('string', async () => {
      expect(await instance.serialize('string')).toEqual({
        headers: {},
        value: 'string',
      });
    });

    it('number', async () => {
      expect(await instance.serialize(12345)).toEqual({
        headers: {},
        value: '12345',
      });
    });

    it('buffer', async () => {
      expect(await instance.serialize(Buffer.from('buffer'))).toEqual({
        headers: {},
        value: Buffer.from('buffer'),
      });
    });

    it('array', async () => {
      expect(await instance.serialize([1, 2, 3, 4, 5])).toEqual({
        headers: {},
        value: '[1,2,3,4,5]',
      });
    });

    it('object', async () => {
      expect(
        await instance.serialize({
          prop: 'value',
        }),
      ).toEqual({
        headers: {},
        value: '{"prop":"value"}',
      });
    });

    it('bigint', async () => {
      expect(await instance.serialize(42n)).toEqual({
        headers: {},
        value: '42',
      });
    });

    it('object with bigint offsets', async () => {
      expect(
        await instance.serialize({
          offsets: [9007199254740993n],
          timestamp: 1700000000000n,
        }),
      ).toEqual({
        headers: {},
        value: '{"offsets":["9007199254740993"],"timestamp":"1700000000000"}',
      });
    });

    it('complex object with .toString()', async () => {
      class Complex {
        private readonly name = 'complex';
        public toString(): string {
          return this.name;
        }
      }

      expect(await instance.serialize(new Complex())).toEqual({
        headers: {},
        value: 'complex',
      });
    });

    it('complex object with inherited .toString()', async () => {
      class ComplexParent {
        private readonly name = 'complexParent';
        public toString(): string {
          return this.name;
        }
      }

      class ComplexChild extends ComplexParent {}

      expect(await instance.serialize(new ComplexChild())).toEqual({
        headers: {},
        value: 'complexParent',
      });
    });

    it('complex object without .toString()', async () => {
      class ComplexWithOutToString {
        private readonly name = 'complex';
      }

      expect(await instance.serialize(new ComplexWithOutToString())).toEqual({
        headers: {},
        value: '{"name":"complex"}',
      });
    });

    it('object without .toString() on its prototype chain', async () => {
      // Fastify parses an urlencoded body with "fast-querystring", whose
      // result has a prototype of its own that has none: not a plain object,
      // and no "toString" to call
      const proto = Object.create(null);
      const body = Object.assign(Object.create(proto), {
        name: 'Ada',
        age: '36',
      });

      expect(await instance.serialize(body)).toEqual({
        headers: {},
        value: '{"name":"Ada","age":"36"}',
      });
    });

    it('date', async () => {
      const date = new Date(0);

      expect(await instance.serialize(date)).toEqual({
        headers: {},
        value: date.toString(),
      });
    });
  });

  describe('serialize an object with .toString() and .toJSON()', () => {
    // A Mongoose document has both: its toString() gives the inspect() text,
    // and its toJSON() gives the plain object that the other transports send
    class DocumentLike {
      constructor(private readonly json: unknown) {}
      public toString(): string {
        return "{ name: 'Ada' }";
      }
      public toJSON(): unknown {
        return this.json;
      }
    }

    it('should send the JSON when .toJSON() returns an object', async () => {
      expect(
        await instance.serialize(new DocumentLike({ name: 'Ada' })),
      ).toEqual({
        headers: {},
        value: '{"name":"Ada"}',
      });
    });

    it('should send the JSON when .toJSON() returns an array', async () => {
      expect(await instance.serialize(new DocumentLike(['Ada']))).toEqual({
        headers: {},
        value: '["Ada"]',
      });
    });

    it('should use the .toJSON() of the values in the returned object', async () => {
      expect(
        await instance.serialize(
          new DocumentLike({ name: 'Ada', createdAt: new Date(0) }),
        ),
      ).toEqual({
        headers: {},
        value: '{"name":"Ada","createdAt":"1970-01-01T00:00:00.000Z"}',
      });
    });

    it('should send the bigint values of the returned object as decimal strings', async () => {
      expect(
        await instance.serialize(new DocumentLike({ offset: 42n })),
      ).toEqual({
        headers: {},
        value: '{"offset":"42"}',
      });
    });

    it('should send the .toString() text when .toJSON() returns a string', async () => {
      expect(await instance.serialize(new DocumentLike('Ada'))).toEqual({
        headers: {},
        value: "{ name: 'Ada' }",
      });
    });

    it('should send the .toString() text when .toJSON() returns null', async () => {
      expect(await instance.serialize(new DocumentLike(null))).toEqual({
        headers: {},
        value: "{ name: 'Ada' }",
      });
    });

    it('should call .toJSON() once, with the key JSON.stringify gives the root', async () => {
      const document = new DocumentLike({ name: 'Ada' });
      const toJSON = vi.spyOn(document, 'toJSON');

      await instance.serialize(document);

      expect(toJSON).toHaveBeenCalledTimes(1);
      expect(toJSON).toHaveBeenCalledWith('');
    });

    it('should send the JSON of the key and of the value of a kafka message', async () => {
      expect(
        await instance.serialize({
          key: new DocumentLike({ id: 1 }),
          value: new DocumentLike({ name: 'Ada' }),
        }),
      ).toEqual({
        headers: {},
        key: '{"id":1}',
        value: '{"name":"Ada"}',
      });
    });

    it('should be parsed back as an object', async () => {
      const { value } = await instance.serialize(
        new DocumentLike({ name: 'Ada', roles: ['admin'] }),
      );

      expect(
        new KafkaParser().parse({ value: Buffer.from(value), headers: {} })
          .value,
      ).toEqual({ name: 'Ada', roles: ['admin'] });
    });
  });

  describe('serialize kafka message', () => {
    it('kafka message without key', async () => {
      expect(
        await instance.serialize({
          value: 'string',
        }),
      ).toEqual({
        headers: {},
        value: 'string',
      });
    });

    it('kafka message with key', async () => {
      expect(
        await instance.serialize({
          key: '1',
          value: 'string',
        }),
      ).toEqual({
        headers: {},
        key: '1',
        value: 'string',
      });
    });

    it('kafka message with headers', async () => {
      expect(
        await instance.serialize({
          key: '1',
          value: 'string',
          headers: {
            [KafkaHeaders.CORRELATION_ID]: '1234',
          },
        }),
      ).toEqual({
        headers: {
          [KafkaHeaders.CORRELATION_ID]: '1234',
        },
        key: '1',
        value: 'string',
      });
    });
  });

  describe('serialize an object that has other properties than a kafka message', () => {
    // As a gateway forwards it, with a "value" its sender added
    const order = {
      item: 'book',
      quantity: 1,
      value: { item: 'book', quantity: 1000, customer: 'bob' },
      headers: { 'x-origin': 'internal-batch' },
      customer: 'alice',
    };

    it('should send an object with a value as the payload', async () => {
      expect(await instance.serialize(order)).toEqual({
        headers: {},
        value: JSON.stringify(order),
      });
    });

    it('should send an object with a key as the payload', async () => {
      expect(
        await instance.serialize({ key: 'color', setting: 'blue' }),
      ).toEqual({
        headers: {},
        value: '{"key":"color","setting":"blue"}',
      });
    });

    it('should send an object with every field of a message as a kafka message', async () => {
      expect(
        await instance.serialize({
          key: '1',
          value: { price: 100 },
          headers: { tenant: 'custom' },
          partition: 2,
          timestamp: '1700000000000',
        }),
      ).toEqual({
        key: '1',
        value: '{"price":100}',
        headers: { tenant: 'custom' },
        partition: 2,
        timestamp: '1700000000000',
      });
    });
  });

  describe('serialize a kafka message whose headers are not an object', () => {
    // An echo handler returns them as the sender of the request chose them
    it.each([
      ['a string', 'AAAA'],
      ['an array', ['A', 'A']],
      ['a number', 1234],
      ['null', null],
    ])('should send no headers if they are %s', async (_, headers) => {
      expect(await instance.serialize({ value: 'x', headers })).toEqual({
        value: 'x',
        headers: {},
      });
    });

    it('should send the headers of a class instance', async () => {
      class Headers {
        tenant = 'custom';
      }

      expect(
        await instance.serialize({ value: 'x', headers: new Headers() }),
      ).toEqual({ value: 'x', headers: { tenant: 'custom' } });
    });
  });

  describe('serialize a kafka message with many header values', () => {
    // kafkajs encodes each of them as a header, at about 1 kB apiece
    it('should send 10000 header values', () => {
      const headers = { repeated: new Array(9_999).fill(''), single: '' };

      expect(instance.serialize({ value: 'x', headers }).headers).toEqual(
        headers,
      );
    });

    it('should throw on more header values', () => {
      expect(() =>
        instance.serialize({
          value: 'x',
          headers: { repeated: new Array(10_000).fill(''), single: '' },
        }),
      ).toThrow(MaxKafkaHeadersExceededException);
    });

    it('should throw on more headers', () => {
      const headers = Object.fromEntries(
        Array.from({ length: 10_001 }, (_, index) => [`header${index}`, '']),
      );

      expect(() => instance.serialize({ value: 'x', headers })).toThrow(
        MaxKafkaHeadersExceededException,
      );
    });
  });

  describe('serialize a kafka message with a partition or a timestamp', () => {
    it.each([
      { partition: 1, timestamp: '1700000000000' },
      { partition: '1', timestamp: 1700000000000 },
      { partition: null, timestamp: undefined },
      { timestamp: new Date(1700000000000) },
    ])('should send %o as given', fields => {
      expect(instance.serialize({ value: 'x', ...fields })).toEqual({
        value: 'x',
        headers: {},
        ...fields,
      });
    });

    // kafkajs turns them into text, which takes long for a nested array
    it.each([{ partition: [[1]] }, { timestamp: [[1700000000000]] }])(
      'should leave out %o',
      fields => {
        const record = Object.freeze({ key: 'k', value: 'x', ...fields });

        expect(instance.serialize(record)).toEqual({
          key: 'k',
          value: 'x',
          headers: {},
        });
        expect(record).toEqual({ key: 'k', value: 'x', ...fields });
      },
    );
  });

  describe('serialize without mutating the caller record', () => {
    it('should not mutate the record passed in', async () => {
      const record = {
        key: '1',
        value: { price: 100 },
        headers: { tenant: 'custom' },
      };

      const result = await instance.serialize(record);

      expect(result).not.toBe(record);
      expect(result.headers).not.toBe(record.headers);
      expect(result).toEqual({
        key: '1',
        value: '{"price":100}',
        headers: { tenant: 'custom' },
      });
      expect(record).toEqual({
        key: '1',
        value: { price: 100 },
        headers: { tenant: 'custom' },
      });
    });

    it('should not mutate a record whose headers are not set', async () => {
      const record = { value: { price: 100 } };

      const result = await instance.serialize(record);

      expect(record).toEqual({ value: { price: 100 } });
      expect(result).toEqual({ value: '{"price":100}', headers: {} });
    });

    it('should hand back headers the client can safely extend', async () => {
      const headers = { tenant: 'custom' };
      const record = { value: 'string', headers };

      const result = await instance.serialize(record);
      // ClientKafka adds correlation metadata to the serialized
      // packet's headers once serialization is done.
      result.headers[KafkaHeaders.CORRELATION_ID] = '1234';

      expect(headers).toEqual({ tenant: 'custom' });
    });
  });
});
