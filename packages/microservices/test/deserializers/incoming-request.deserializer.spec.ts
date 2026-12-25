import { IncomingRequestDeserializer } from '../../deserializers/incoming-request.deserializer.js';
import { IncomingRequest } from '../../interfaces/index.js';

describe('IncomingRequestDeserializer', () => {
  let instance: IncomingRequestDeserializer;
  beforeEach(() => {
    instance = new IncomingRequestDeserializer();
  });
  describe('deserialize', () => {
    describe('when response is not external', () => {
      it('should return the same value unchanged', () => {
        const incomingRequest: IncomingRequest = {
          id: '1',
          pattern: 'pattern',
          data: [],
        };
        expect(instance.deserialize(incomingRequest)).toBe(incomingRequest);
      });

      it.each([
        { data: [] },
        { id: '1', data: [] },
        { data: [], metadata: {} },
        { pattern: 'pattern' },
      ])(
        'should return packets with only packet keys (%j) unchanged',
        incomingRequest => {
          expect(instance.deserialize(incomingRequest)).toBe(incomingRequest);
        },
      );

      it('should return packets with a pattern and other keys unchanged', () => {
        const incomingRequest = {
          pattern: 'pattern',
          traceId: '1',
        };
        expect(instance.deserialize(incomingRequest)).toBe(incomingRequest);
      });

      it('should return packets with an id, pattern and other keys unchanged', () => {
        const incomingRequest = {
          id: '1',
          pattern: 'pattern',
          traceId: '1',
        };
        expect(instance.deserialize(incomingRequest)).toBe(incomingRequest);
      });

      it('should return Nest packets with metadata unchanged', () => {
        const incomingRequest: IncomingRequest = {
          id: '1',
          pattern: 'pattern',
          data: [],
          metadata: {},
        };
        expect(instance.deserialize(incomingRequest)).toBe(incomingRequest);
      });
    });
    describe('otherwise', () => {
      describe('when options are passed in', () => {
        it('should map to the internal schema', () => {
          const externalRequest = {
            array: [1, 2, 3],
          };
          const options = {
            channel: 'test',
          };
          expect(instance.deserialize(externalRequest, options)).toEqual({
            pattern: options.channel,
            data: externalRequest,
          });
        });

        it.each([
          { eventType: 'profile.updated', data: { userId: 42 } },
          { id: '1', data: { userId: 42 }, traceId: '1' },
          { id: 'business-id' },
          42,
          'external request',
        ])(
          'should map an external value (%j) to the internal schema',
          value => {
            const options = {
              channel: 'test',
            };
            expect(instance.deserialize(value, options)).toEqual({
              pattern: options.channel,
              data: value,
            });
          },
        );
      });
      describe('when options are undefined', () => {
        it('should map to proper schema with undefined values', () => {
          expect(instance.deserialize({})).toEqual({
            pattern: undefined,
            data: undefined,
          });
        });
      });
    });
  });
});
