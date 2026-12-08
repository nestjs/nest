import { PIPES_METADATA } from '../../constants.js';
import type { PipeTransform } from '../../interfaces/index.js';

type PipeLike = PipeTransform | Function;

/** 将管道实例或类绑定到方法或 Controller，并累积到元数据。 */
export function UsePipes(...pipes: PipeLike[]): MethodDecorator & ClassDecorator {
  return (target: any, _key?: string | symbol, descriptor?: TypedPropertyDescriptor<any>) => {
    // 方法装饰器写方法函数；类装饰器写类本身
    const metadataTarget = descriptor ? descriptor.value : target;
    const existing: PipeLike[] = Reflect.getMetadata(PIPES_METADATA, metadataTarget) ?? [];

    Reflect.defineMetadata(PIPES_METADATA, [...existing, ...pipes], metadataTarget);
    return descriptor ?? target;
  };
}
