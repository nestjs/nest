import { SetMetadata } from '../../common/index.js';

export interface CreateDecoratorOptions<TParam = any, TTransformed = TParam> {
  key?: string;
  transform?: (value: TParam) => TTransformed;
}

export type ReflectableDecorator<TParam, TTransformed = TParam> = ((
  value?: TParam,
) => MethodDecorator & ClassDecorator) & {
  KEY: string;
};

/** 提供读取处理器元数据与创建强类型装饰器的能力。 */
export class Reflector {
  static createDecorator<TParam, TTransformed = TParam>(
    options: CreateDecoratorOptions<TParam, TTransformed> = {},
  ): ReflectableDecorator<TParam, TTransformed> {
    // 官方用 uid 生成 key；学习版用随机串即可。
    const metadataKey = options.key ?? `__custom:${Math.random().toString(36).slice(2)}`;
    const decoratorFn =
      (metadataValue: TParam) => (target: object | Function, key?: string | symbol, descriptor?: any) => {
        const value = options.transform ? options.transform(metadataValue) : metadataValue;
        // 与官方一致：未传值时写入空对象标记。
        SetMetadata(metadataKey, value === undefined ? {} : value)(target, key!, descriptor);
      };

    decoratorFn.KEY = metadataKey;
    return decoratorFn as ReflectableDecorator<TParam, TTransformed>;
  }

  get<TResult = any>(metadataKeyOrDecorator: any, target: Function | object): TResult {
    const metadataKey = (metadataKeyOrDecorator as ReflectableDecorator<unknown>).KEY ?? metadataKeyOrDecorator;

    return Reflect.getMetadata(metadataKey, target);
  }
}
