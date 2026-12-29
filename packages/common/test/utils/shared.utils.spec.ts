import {
  addLeadingSlash,
  isClass,
  isConstructor,
  isEmpty,
  isEmptyArray,
  isFunction,
  isNil,
  isNumber,
  isObject,
  isPlainObject,
  isString,
  isSymbol,
  isUndefined,
  normalizePath,
  stripEndSlash,
} from '../../utils/shared.utils.js';

function Foo(a) {
  this.a = 1;
}

describe('Shared utils', () => {
  describe('isUndefined', () => {
    it('should return true when obj is undefined', () => {
      expect(isUndefined(undefined)).toBe(true);
    });
    it('should return false when object is not undefined', () => {
      expect(isUndefined({})).toBe(false);
    });
    it('should return false for falsy values like false, 0, or empty string', () => {
      expect(isUndefined(false)).toBe(false);
      expect(isUndefined(0)).toBe(false);
      expect(isUndefined('')).toBe(false);
    });
  });

  describe('isFunction', () => {
    it('should return true when obj is function', () => {
      expect(isFunction(() => ({}))).toBe(true);
    });
    it('should return false when object is not function', () => {
      expect(isFunction(null)).toBe(false);
      expect(isFunction(undefined)).toBe(false);
    });
  });

  describe('isClass', () => {
    // Built from a string, as the test transform would reformat the source.
    const evaluate = (source: string) => new Function(`return ${source}`)();

    it.each([
      'class A {}',
      'class {}',
      'class{}',
      'class extends Map{}',
      'class\nA{}',
    ])('should return true for %j', source => {
      expect(isClass(evaluate(source))).toBe(true);
    });
    it.each([
      '() => {}',
      'function A() {}',
      '({ class() {} }).class',
      '({ classify() {} }).classify',
    ])('should return false for %j', source => {
      expect(isClass(evaluate(source))).toBe(false);
    });
    it('should return false when object is not a function', () => {
      expect(isClass('class A {}')).toBe(false);
      expect(isClass(undefined)).toBe(false);
    });
  });

  describe('isObject', () => {
    it('should return true when obj is object', () => {
      expect(isObject({})).toBe(true);
    });

    it('should return false when object is not object', () => {
      expect(isObject(3)).toBe(false);
      expect(isObject(null)).toBe(false);
      expect(isObject(undefined)).toBe(false);
    });
  });

  describe('isPlainObject', () => {
    it('should return true when obj is plain object', () => {
      expect(isPlainObject({})).toBe(true);
      expect(isPlainObject({ prop: true })).toBe(true);
      expect(
        isPlainObject({
          constructor: Foo,
        }),
      ).toBe(true);
      expect(isPlainObject(Object.create(null))).toBe(true);
    });
    it('should return false when object is not object', () => {
      expect(isPlainObject(3)).toBe(false);
      expect(isPlainObject(null)).toBe(false);
      expect(isPlainObject(undefined)).toBe(false);
      expect(isPlainObject([1, 2, 3])).toBe(false);
      expect(isPlainObject(new Date())).toBe(false);
      expect(isPlainObject(new Foo(1))).toBe(false);
    });
    it('should return false for objects with custom prototypes', () => {
      function CustomObject() {}
      expect(isPlainObject(new CustomObject())).toBe(false);
    });
    it('should return false when the prototype constructor is an arrow function', () => {
      expect(isPlainObject(Object.create({ constructor: () => ({}) }))).toBe(
        false,
      );
    });
  });

  describe('isString', () => {
    it('should return true when val is a string', () => {
      expect(isString('true')).toBe(true);
    });
    it('should return false when val is not a string', () => {
      expect(isString(new String('fine'))).toBe(false);
      expect(isString(false)).toBe(false);
      expect(isString(null)).toBe(false);
      expect(isString(undefined)).toBe(false);
    });
  });

  describe('isSymbol', () => {
    it('should return true when val is a Symbol', () => {
      expect(isSymbol(Symbol())).toBe(true);
    });
    it('should return false when val is not a symbol', () => {
      expect(isSymbol('Symbol()')).toBe(false);
      expect(isSymbol(false)).toBe(false);
      expect(isSymbol(null)).toBe(false);
      expect(isSymbol(undefined)).toBe(false);
    });
    it('should return false for invalid Symbol objects', () => {
      expect(isSymbol(Object(Symbol()))).toBe(false);
    });
  });

  describe('isNumber', () => {
    it('should return true when val is a number or NaN', () => {
      expect(isNumber(1)).toBe(true);
      expect(isNumber(1.23)).toBe(true); // with decimals
      expect(isNumber(123e-5)).toBe(true); // scientific (exponent) notation
      expect(isNumber(0o1)).toBe(true); // octal notation
      expect(isNumber(0b1)).toBe(true); // binary notation
      expect(isNumber(0x1)).toBe(true); // hexadecimal notation
      expect(isNumber(NaN)).toBe(true);
      expect(isNumber(Infinity)).toBe(true);
      expect(isNumber(-Infinity)).toBe(true);
    });
    it('should return false when val is not a number', () => {
      // expect(isNumber(1n)).toBe(false); // big int (available on ES2020)
      expect(isNumber('1')).toBe(false); // string
      expect(isNumber(undefined)).toBe(false); // nullish
      expect(isNumber(null)).toBe(false); // nullish
      expect(isNumber(new Number(123))).toBe(false); // number
    });
  });

  describe('isConstructor', () => {
    it('should return true when string is equal to constructor', () => {
      expect(isConstructor('constructor')).toBe(true);
    });
    it('should return false when string is not equal to constructor', () => {
      expect(isConstructor('nope')).toBe(false);
    });
    it('should return false for non-string values', () => {
      expect(isConstructor(null)).toBe(false);
      expect(isConstructor(undefined)).toBe(false);
      expect(isConstructor(123)).toBe(false);
    });
  });

  describe('addLeadingSlash', () => {
    it('should return the validated path ("add / if not exists")', () => {
      expect(addLeadingSlash('nope')).toEqual('/nope');
      expect(addLeadingSlash('{:nope}')).toEqual('/{:nope}');
    });
    it('should return the same path', () => {
      expect(addLeadingSlash('/nope')).toEqual('/nope');
      expect(addLeadingSlash('{/:nope}')).toEqual('{/:nope}');
    });
    it('should return empty path', () => {
      expect(addLeadingSlash('')).toEqual('');
      expect(addLeadingSlash(null!)).toEqual('');
      expect(addLeadingSlash(undefined)).toEqual('');
    });
    it('should handle paths with special characters', () => {
      expect(addLeadingSlash('path-with-special-chars!@#$%^&*()')).toEqual(
        '/path-with-special-chars!@#$%^&*()',
      );
    });
  });

  describe('normalizePath', () => {
    it('should remove all trailing slashes at the end of the path', () => {
      expect(normalizePath('path/')).toEqual('/path');
      expect(normalizePath('path///')).toEqual('/path');
      expect(normalizePath('/path/path///')).toEqual('/path/path');
    });
    it('should replace all slashes with only one slash', () => {
      expect(normalizePath('////path/')).toEqual('/path');
      expect(normalizePath('///')).toEqual('/');
      expect(normalizePath('/path////path///')).toEqual('/path/path');
      expect(normalizePath('path////path///')).toEqual('/path/path');
      expect(normalizePath('path//path')).toEqual('/path/path');
      expect(normalizePath('a///b//c/')).toEqual('/a/b/c');
    });
    it('should return / for empty path', () => {
      expect(normalizePath('')).toEqual('/');
      expect(normalizePath(null!)).toEqual('/');
      expect(normalizePath(undefined)).toEqual('/');
    });
    it('should not add a leading slash before an optional group that starts with one', () => {
      expect(normalizePath('{/:lang}')).toEqual('{/:lang}');
      expect(normalizePath('{/:lang}/cats/')).toEqual('{/:lang}/cats');
      expect(normalizePath('{/:lang}//cats')).toEqual('{/:lang}/cats');
    });
    it('should keep the leading slash of other paths that start with a group', () => {
      expect(normalizePath('{:lang}')).toEqual('/{:lang}');
      expect(normalizePath('/{/:lang}')).toEqual('/{/:lang}');
    });
  });

  describe('isNil', () => {
    it('should return true when obj is undefined or null', () => {
      expect(isNil(undefined)).toBe(true);
      expect(isNil(null)).toBe(true);
    });
    it('should return false when object is not undefined and null', () => {
      expect(isNil('3')).toBe(false);
    });
    it('should return false for falsy values like false, 0, or empty string', () => {
      expect(isNil(false)).toBe(false);
      expect(isNil(0)).toBe(false);
      expect(isNil('')).toBe(false);
    });
  });

  describe('isEmpty', () => {
    it('should return true when array is empty or not exists', () => {
      expect(isEmpty([])).toBe(true);
    });

    it('should return false when array is not empty', () => {
      expect(isEmpty([1, 2])).toBe(false);
    });
    it('should return false for non-array values', () => {
      expect(isEmpty({})).toBe(false);
      expect(isEmpty('')).toBe(false);
      expect(isEmpty(0)).toBe(false);
      expect(isEmpty(false)).toBe(false);
      expect(isEmpty(Symbol())).toBe(false);
      expect(isEmpty(() => {})).toBe(false);
    });
  });

  describe('isEmptyArray', () => {
    it('should return true when array is empty', () => {
      expect(isEmptyArray([])).toBe(true);
    });

    it('should return false when array is not empty', () => {
      expect(isEmptyArray([1, 2])).toBe(false);
      expect(isEmptyArray(['a', 'b', 'c'])).toBe(false);
      expect(isEmptyArray([{}])).toBe(false);
    });

    it('should return false for non-array values', () => {
      expect(isEmptyArray(null)).toBe(false);
      expect(isEmptyArray(undefined)).toBe(false);
      expect(isEmptyArray({})).toBe(false);
      expect(isEmptyArray('')).toBe(false);
      expect(isEmptyArray(0)).toBe(false);
      expect(isEmptyArray(false)).toBe(false);
      expect(isEmptyArray(Symbol())).toBe(false);
      expect(isEmptyArray(() => {})).toBe(false);
    });

    it('should return false for array-like objects', () => {
      expect(isEmptyArray({ length: 0 })).toBe(false);
      expect(isEmptyArray({ length: 1 })).toBe(false);
    });

    it('should return false for sparse arrays', () => {
      const sparseArray = new Array(3);
      expect(isEmptyArray(sparseArray)).toBe(false);
    });
  });

  describe('stripEndSlash', () => {
    it('should strip end slash if present', () => {
      expect(stripEndSlash('/cats/')).toBe('/cats');
    });
    it('should return the same path if no trailing slash exists', () => {
      expect(stripEndSlash('/cats')).toBe('/cats');
    });
  });
});
