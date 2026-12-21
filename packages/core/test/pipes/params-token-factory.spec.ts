import { RouteParamtypes } from '../../../common/enums/route-paramtypes.enum.js';
import { ParamsTokenFactory } from '../../pipes/params-token-factory.js';

describe('ParamsTokenFactory', () => {
  let factory: ParamsTokenFactory;
  beforeEach(() => {
    factory = new ParamsTokenFactory();
  });
  describe('exchangeEnumForString', () => {
    describe('when key is', () => {
      describe(`RouteParamtypes.BODY`, () => {
        it('should return body object', () => {
          expect(factory.exchangeEnumForString(RouteParamtypes.BODY)).toEqual(
            'body',
          );
        });
      });
      describe(`RouteParamtypes.RAW_BODY`, () => {
        it('should return body object', () => {
          expect(
            factory.exchangeEnumForString(RouteParamtypes.RAW_BODY),
          ).toEqual('body');
        });
      });
      describe(`RouteParamtypes.QUERY`, () => {
        it('should return query object', () => {
          expect(factory.exchangeEnumForString(RouteParamtypes.QUERY)).toEqual(
            'query',
          );
        });
      });
      describe(`RouteParamtypes.PARAM`, () => {
        it('should return params object', () => {
          expect(factory.exchangeEnumForString(RouteParamtypes.PARAM)).toEqual(
            'param',
          );
        });
      });
      describe('not available', () => {
        it('should return "custom"', () => {
          expect(factory.exchangeEnumForString(-1 as any)).toEqual('custom');
        });
      });
    });
  });
});
