import type { Type } from '../interfaces/type.interface.js';

export const isUndefined = (obj: unknown): obj is undefined =>
  typeof obj === 'undefined';

export const isObject = (fn: unknown): fn is object =>
  !isNil(fn) && typeof fn === 'object';

export const isPlainObject = (fn: unknown): fn is object => {
  if (!isObject(fn)) {
    return false;
  }
  const proto = Object.getPrototypeOf(fn);
  if (proto === null) {
    return true;
  }
  const ctor = Object.hasOwn(proto, 'constructor') && proto.constructor;
  return (
    typeof ctor === 'function' &&
    Function.prototype.toString.call(ctor) ===
      Function.prototype.toString.call(Object) &&
    ctor instanceof ctor
  );
};

export const addLeadingSlash = (path?: string): string =>
  path && typeof path === 'string'
    ? path.charAt(0) !== '/' && path.substring(0, 2) !== '{/'
      ? '/' + path
      : path
    : '';

export const normalizePath = (path?: string): string => {
  if (!path) {
    return '/';
  }
  const normalized = ('/' + path.replace(/\/+$/, '')).replace(/\/+/g, '/');
  // An optional group that starts with a slash ("{/:lang}") already holds the
  // leading slash, and adding one would make it required (see addLeadingSlash)
  return path.startsWith('{/') ? normalized.slice(1) : normalized;
};

export const stripEndSlash = (path: string): string =>
  path.endsWith('/') ? path.slice(0, -1) : path;

export const isFunction = (val: unknown): val is Function =>
  typeof val === 'function';

// Minifiers emit an anonymous class as `class{...}`, without a space.
export const isClass = (val: unknown): val is Type<unknown> =>
  isFunction(val) && /^class[\s{]/.test(Function.prototype.toString.call(val));

export const isString = (val: unknown): val is string =>
  typeof val === 'string';

export const isNumber = (val: unknown): val is number =>
  typeof val === 'number';

export const isConstructor = (val: unknown): boolean => val === 'constructor';

export const isNil = (val: unknown): val is null | undefined =>
  isUndefined(val) || val === null;

export const isEmpty = (value: unknown): boolean => {
  if (isNil(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return false;
};

export const isEmptyArray = (array: unknown): boolean => {
  if (!Array.isArray(array)) {
    return false;
  }
  return array.length === 0;
};

export const isSymbol = (val: unknown): val is symbol =>
  typeof val === 'symbol';
