import { GUARDS_METADATA } from '../../constants.js';
import type { CanActivate } from '../../interfaces/index.js';

type GuardLike = CanActivate | Function;

/** 将 Guard 实例或类绑定到方法或 Controller，并累积到元数据。 */
export function UseGuards(...guards: GuardLike[]): MethodDecorator & ClassDecorator {
  return (target: any, _key?: string | symbol, descriptor?: TypedPropertyDescriptor<any>) => {
    // 方法装饰器写方法函数；类装饰器写类本身
    const metadataTarget = descriptor ? descriptor.value : target;
    const existing: GuardLike[] = Reflect.getMetadata(GUARDS_METADATA, metadataTarget) ?? [];

    Reflect.defineMetadata(GUARDS_METADATA, [...existing, ...guards], metadataTarget);
    return descriptor ?? target;
  };
}
