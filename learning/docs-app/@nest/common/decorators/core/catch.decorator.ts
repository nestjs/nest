import { CATCH_WATERMARK, FILTER_CATCH_EXCEPTIONS } from '../../constants.js';

/** 标记异常过滤器类，并记录它要捕获的异常类型。 */
export function Catch(...exceptions: Function[]): ClassDecorator {
  return (target: object) => {
    Reflect.defineMetadata(CATCH_WATERMARK, true, target);
    Reflect.defineMetadata(FILTER_CATCH_EXCEPTIONS, exceptions, target);
  };
}
