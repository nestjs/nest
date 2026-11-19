import { PROPERTY_DEPS_METADATA, SELF_DECLARED_DEPS_METADATA } from '../../constants.js';
import type { InjectionToken } from '../../interfaces/modules/module-metadata.interface.js';

type PropertyDependency = {
  key: string | symbol;
  type: Function;
};

type ConstructorDependency = {
  index: number;
  param: InjectionToken;
};

export function Inject(token: Function): PropertyDecorator & ParameterDecorator;
export function Inject(token: string | symbol): ParameterDecorator;
export function Inject(token: InjectionToken): PropertyDecorator & ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex?: number) => {
    if (parameterIndex !== undefined) {
      // 记下构造函数的参数位置和 token，供容器之后解析。
      const dependencies: ConstructorDependency[] = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? [];

      Reflect.defineMetadata(
        SELF_DECLARED_DEPS_METADATA,
        [...dependencies, { index: parameterIndex, param: token }],
        target,
      );
      return;
    }

    if (propertyKey === undefined || typeof token !== 'function') {
      throw new Error('属性注入目前只支持类 token');
    }

    const properties: PropertyDependency[] = Reflect.getMetadata(PROPERTY_DEPS_METADATA, target.constructor) ?? [];

    const updatedProperties = [
      ...properties.filter((property) => property.key !== propertyKey),
      { key: propertyKey, type: token },
    ];

    Reflect.defineMetadata(PROPERTY_DEPS_METADATA, updatedProperties, target.constructor);
  };
}
