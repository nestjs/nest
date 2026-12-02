import { EXCEPTION_FILTERS_METADATA } from '../../constants.js';
import type { ExceptionFilter } from '../../interfaces/index.js';

type FilterLike = ExceptionFilter | Function;

/** 将过滤器实例或类绑定到方法或 Controller，并累积到元数据。 */
export function UseFilters(...filters: FilterLike[]): MethodDecorator & ClassDecorator {
  return (target: any, _key?: string | symbol, descriptor?: TypedPropertyDescriptor<any>) => {
    // 方法装饰器写方法函数；类装饰器写类本身
    const metadataTarget = descriptor ? descriptor.value : target;
    const existing: FilterLike[] = Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, metadataTarget) ?? [];

    Reflect.defineMetadata(EXCEPTION_FILTERS_METADATA, [...existing, ...filters], metadataTarget);
    return descriptor ?? target;
  };
}
