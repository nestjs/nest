import {
  appendField,
  closeArrayGaps,
} from '../../../multipart/multipart/append-field.util.js';

describe('appendField', () => {
  const build = (entries: [string, string][]) => {
    const store = Object.create(null);
    for (const [key, value] of entries) {
      appendField(store, key, value);
    }
    closeArrayGaps(store);
    return JSON.parse(JSON.stringify(store));
  };

  it('should set plain keys and turn repeated keys into arrays', () => {
    expect(
      build([
        ['a', '1'],
        ['b', '2'],
        ['b', '3'],
      ]),
    ).toEqual({ a: '1', b: ['2', '3'] });
  });

  it('should nest objects and arrays', () => {
    expect(
      build([
        ['user[name]', 'Ada'],
        ['user[roles][]', 'admin'],
        ['user[roles][]', 'dev'],
        ['tags[0]', 'a'],
        ['tags[1]', 'b'],
        ['list[0][id]', '1'],
      ]),
    ).toEqual({
      user: { name: 'Ada', roles: ['admin', 'dev'] },
      tags: ['a', 'b'],
      list: [{ id: '1' }],
    });
  });

  it('should keep malformed paths as literal keys', () => {
    expect(
      build([
        ['a[b', '1'],
        ['[x]', '2'],
        ['c[]d', '3'],
      ]),
    ).toEqual({ 'a[b': '1', '[x]': '2', 'c[]d': '3' });
  });

  it('should turn an array into an object when a named key follows', () => {
    expect(
      build([
        ['a[0]', 'x'],
        ['a[k]', 'y'],
      ]),
    ).toEqual({ a: { 0: 'x', k: 'y' } });
  });

  it('should turn a sparse array into an object by its items only', () => {
    const store = Object.create(null);

    appendField(store, 'a[4294967294]', 'last');
    appendField(store, 'a[name]', 'named');

    expect({ ...store.a }).toEqual({ '4294967294': 'last', name: 'named' });
  });

  it('should refuse to append to an array that has the maximum length', () => {
    const store = Object.create(null);
    appendField(store, 'a[4294967294]', 'last');

    expect(appendField(store, 'a[]', 'more')).toBe(false);
  });

  it('should keep a scalar under the empty key when it gains children', () => {
    expect(
      build([
        ['a', 'x'],
        ['a[b]', 'y'],
      ]),
    ).toEqual({ a: { '': 'x', b: 'y' } });
  });

  it.each(['__proto__', '__proto__[x]', 'a[constructor]', 'a[prototype][x]'])(
    'should refuse the prototype-polluting name %s',
    key => {
      const store = Object.create(null);
      expect(appendField(store, key, '1')).toBe(false);
      expect(Object.keys(store)).toEqual([]);
      expect(({} as any).x).toBeUndefined();
    },
  );
});

describe('closeArrayGaps', () => {
  it('should keep the items of an indexed array without a slot per index until then', () => {
    const store = Object.create(null);
    appendField(store, 'a[999]', 'x');
    appendField(store, 'b[0][c][999]', 'y');
    expect(Array.isArray(store.a)).toBe(false);
    closeArrayGaps(store);
    expect(store.a).toEqual(['x']);
    expect(store.b).toEqual([{ c: ['y'] }]);
  });

  it('should append to indexed items after their last index', () => {
    const store = Object.create(null);
    appendField(store, 'a[5]', 'x');
    appendField(store, 'a[]', 'y');
    appendField(store, 'a[2]', 'z');
    appendField(store, 'a', 'w');
    closeArrayGaps(store);
    expect(store.a).toEqual(['z', 'x', 'y', 'w']);
  });

  it('should serialize indexed items as the array they become', () => {
    const store = Object.create(null);
    appendField(store, 'a[3]', 'x');
    appendField(store, 'a[1][b][2]', 'y');
    expect(JSON.parse(JSON.stringify(store))).toEqual({
      a: [{ b: ['y'] }, 'x'],
    });
  });

  it('should index an array that was appended to', () => {
    const store = Object.create(null);
    appendField(store, 'a[]', 'x');
    appendField(store, 'a[3]', 'y');
    closeArrayGaps(store);
    expect(store.a).toEqual(['x', 'y']);
  });

  it('should close the gaps of nested arrays and keep the order of the values', () => {
    const store = Object.create(null);
    appendField(store, 'outer[2][list][5]', 'z');
    appendField(store, 'outer[0]', 'first');
    appendField(store, 'dense[]', 'a');
    appendField(store, 'dense[]', 'b');
    closeArrayGaps(store);
    expect(JSON.parse(JSON.stringify(store))).toEqual({
      outer: ['first', { list: ['z'] }],
      dense: ['a', 'b'],
    });
    expect(store.outer).toHaveLength(2);
  });
});
