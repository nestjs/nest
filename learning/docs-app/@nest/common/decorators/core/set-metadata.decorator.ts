/** 将任意元数据写到类或方法上；方法装饰器写入 descriptor.value。 */
export function SetMetadata<K = string, V = any>(metadataKey: K, metadataValue: V): MethodDecorator & ClassDecorator {
  return (target: any, _key?: string | symbol, descriptor?: TypedPropertyDescriptor<any>) => {
    if (descriptor) {
      Reflect.defineMetadata(metadataKey, metadataValue, descriptor.value);
      return descriptor;
    }

    Reflect.defineMetadata(metadataKey, metadataValue, target);
    return target;
  };
}
