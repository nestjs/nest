import type { Paramtype } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/internal';

export class ParamsTokenFactory {
  public exchangeEnumForString(type: RouteParamtypes): Paramtype {
    switch (type) {
      case RouteParamtypes.BODY:
      // The raw body is the body, as bytes: a schema given to @RawBody() is
      // validated by the pipes that skip custom decorators
      case RouteParamtypes.RAW_BODY:
        return 'body';
      case RouteParamtypes.PARAM:
        return 'param';
      case RouteParamtypes.QUERY:
        return 'query';
      default:
        return 'custom';
    }
  }
}
