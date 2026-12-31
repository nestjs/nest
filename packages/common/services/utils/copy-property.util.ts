/**
 * Copies a property the way an object spread does, except that:
 *
 * - it defines the property rather than assigning it, so that a "__proto__" key
 *   (which `JSON.parse()` creates) is copied instead of setting the prototype
 *   of the target;
 * - a getter that throws is copied as is, instead of failing the copy.
 */
export function copyProperty(
  target: object,
  source: object,
  key: string | symbol,
): void {
  const descriptor: PropertyDescriptor = {
    enumerable: true,
    configurable: true,
  };
  try {
    descriptor.value = (source as Record<string | symbol, unknown>)[key];
    descriptor.writable = true;
  } catch {
    descriptor.get = Object.getOwnPropertyDescriptor(source, key)?.get;
  }
  if (descriptor.writable && key !== '__proto__' && !(key in target)) {
    // Faster than defining the property
    (target as Record<string | symbol, unknown>)[key] = descriptor.value;
    return;
  }
  Object.defineProperty(target, key, descriptor);
}

/**
 * Merges the enumerable properties of the objects into a new one, where the
 * last object having a property wins.
 */
export function mergeObjects(objects: object[]): Record<string, any> {
  const merged: Record<string, any> = {};
  for (const object of objects) {
    for (const key of Reflect.ownKeys(object)) {
      if (Object.prototype.propertyIsEnumerable.call(object, key)) {
        copyProperty(merged, object, key);
      }
    }
  }
  return merged;
}
