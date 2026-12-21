/*
 * Port of `append-field` (MIT, Copyright (c) 2015 Linus Unnebäck), the helper
 * multer uses to build `req.body` from text fields: `a[b]` nests, `a[0]`
 * indexes, `a[]` appends, and a repeated plain key turns into an array.
 * Ported rather than depended on, as @fastify/multipart is the only external
 * dependency this feature may add.
 * https://github.com/LinusU/node-append-field
 */
interface PathStep {
  type: 'object' | 'array';
  key: string | number;
  last?: boolean;
  append?: boolean;
  nextType?: 'object' | 'array';
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The largest array index, which `push()` cannot go past. */
const MAX_ARRAY_INDEX = 2 ** 32 - 2;

/**
 * The items of an array a field name indexes (`a[3]`), while the form is
 * parsed: an array (or an object) written at an index takes memory for
 * every slot up to it, even the empty ones, and a `Map` does not.
 * `closeArrayGaps()` turns each into an array of its items, in the order of
 * their indexes, once the form is parsed.
 */
class IndexedItems {
  readonly items = new Map<number, unknown>();
  /** The length the array would have. */
  length = 0;

  static from(array: unknown[]) {
    const indexed = new IndexedItems();
    // Only the indices that hold a value, so that the work depends on the
    // number of items rather than on the length of a sparse array.
    for (const index of Object.keys(array)) {
      if (array[index as any] !== undefined) {
        indexed.items.set(Number(index), array[index as any]);
      }
    }
    indexed.length = array.length;
    return indexed;
  }

  set(index: number, value: unknown) {
    this.items.set(index, value);
    if (index <= MAX_ARRAY_INDEX) {
      this.length = Math.max(this.length, index + 1);
    }
  }

  /** Appends `value`, as `push()` does to an array. */
  push(value: unknown) {
    if (this.length > MAX_ARRAY_INDEX) {
      throw new RangeError('Invalid array length');
    }
    this.set(this.length, value);
  }

  toArray() {
    return [...this.items.keys()]
      .sort((a, b) => a - b)
      .map(index => this.items.get(index));
  }

  /** Serialized as the array it becomes, e.g. when `req.body` is logged. */
  toJSON() {
    return this.toArray();
  }
}

function parsePath(key: string): PathStep[] {
  const failure = (): PathStep[] => [{ type: 'object', key, last: true }];
  const firstKey = /^[^[]*/.exec(key)![0];
  if (!firstKey) {
    return failure();
  }

  let pos = firstKey.length;
  let tail: PathStep = { type: 'object', key: firstKey };
  const steps = [tail];

  while (pos < key.length) {
    if (key[pos] === '[' && key[pos + 1] === ']') {
      pos += 2;
      tail.append = true;
      if (pos !== key.length) {
        return failure();
      }
      continue;
    }
    const rest = key.substring(pos);
    let match = /^\[(\d+)\]/.exec(rest);
    if (match) {
      pos += match[0].length;
      tail.nextType = 'array';
      tail = { type: 'array', key: parseInt(match[1], 10) };
      steps.push(tail);
      continue;
    }
    match = /^\[([^\]]+)\]/.exec(rest);
    if (match) {
      pos += match[0].length;
      tail.nextType = 'object';
      tail = { type: 'object', key: match[1] };
      steps.push(tail);
      continue;
    }
    return failure();
  }
  tail.last = true;
  return steps;
}

function valueType(value: unknown) {
  if (value === undefined) {
    return 'undefined';
  }
  if (Array.isArray(value) || value instanceof IndexedItems) {
    return 'array';
  }
  // `null` is a value `@fastify/multipart` may hand over for a JSON field.
  if (typeof value === 'object' && value !== null) {
    return 'object';
  }
  return 'scalar';
}

/**
 * The value `ctx` holds under `key` itself. The containers built here have
 * no prototype, but a JSON field's value (see `appendField`) has one, whose
 * members are not values of the body.
 */
function ownValue(ctx: any, key: string | number) {
  if (ctx instanceof IndexedItems) {
    return ctx.items.get(key as number);
  }
  return Object.hasOwn(ctx, key) ? ctx[key] : undefined;
}

function assign(ctx: any, key: string | number, value: unknown) {
  if (ctx instanceof IndexedItems) {
    ctx.set(key as number, value);
  } else {
    ctx[key] = value;
  }
}

function setLastValue(
  ctx: any,
  step: PathStep,
  current: any,
  value: unknown,
): any {
  switch (valueType(current)) {
    case 'undefined':
      assign(ctx, step.key, step.append ? [value] : value);
      break;
    case 'array':
      current.push(value);
      break;
    case 'object':
      return setLastValue(
        current,
        { type: 'object', key: '', last: true },
        ownValue(current, ''),
        value,
      );
    case 'scalar':
      assign(ctx, step.key, [current, value]);
      break;
  }
  return ctx;
}

function setValue(ctx: any, step: PathStep, current: any, value: unknown): any {
  if (step.last) {
    return setLastValue(ctx, step, current, value);
  }
  let obj: any;
  switch (valueType(current)) {
    case 'undefined':
      obj =
        step.nextType === 'array' ? new IndexedItems() : Object.create(null);
      assign(ctx, step.key, obj);
      return obj;
    case 'object':
      return current;
    case 'array':
      if (current instanceof IndexedItems) {
        if (step.nextType === 'array') {
          return current;
        }
        obj = Object.create(null);
        for (const [index, item] of current.items) {
          obj[index] = item;
        }
      } else {
        // An array appended to (`a[]`), or given as a JSON field
        obj = IndexedItems.from(current);
        if (step.nextType !== 'array') {
          const items = obj.items;
          obj = Object.create(null);
          for (const [index, item] of items) {
            obj[index] = item;
          }
        }
      }
      assign(ctx, step.key, obj);
      return obj;
    case 'scalar':
      obj = Object.create(null);
      obj[''] = current;
      assign(ctx, step.key, obj);
      return obj;
  }
}

/**
 * Appends a text field to `store` using multer's bracket notation.
 * Returns `false` for names it cannot apply: names that would pollute a
 * prototype (leaving `store` untouched) and appends to an array that already
 * has the maximum length. `value` is a string, as with multer, or what
 * `@fastify/multipart` parsed out of a field sent as `application/json`.
 */
export function appendField(
  store: object,
  key: string,
  value: unknown,
): boolean {
  const steps = parsePath(key);
  if (steps.some(step => FORBIDDEN_KEYS.has(String(step.key)))) {
    return false;
  }
  try {
    steps.reduce(
      (ctx, step) => setValue(ctx, step, ownValue(ctx, step.key), value),
      store as any,
    );
  } catch (err) {
    if (err instanceof RangeError) {
      return false;
    }
    throw err;
  }
  return true;
}

/**
 * Closes the gaps in the arrays of a multipart body once it is parsed, as
 * `qs` does for a urlencoded body. A field name picks the index its value is
 * stored at (`tags[1000]`), which leaves the indexes before it empty: the
 * array is longer than the number of values sent, and what copies it skips
 * the empty slots (class-transformer does, for `ValidationPipe`), so the
 * array that was validated would not be the one the route handler gets.
 * The order of the values is kept.
 */
export function closeArrayGaps(store: object): void {
  // Not recursive, as `fieldNestingDepth` may be lifted.
  const pending: object[] = [store];
  while (pending.length > 0) {
    const container = pending.pop()! as any;
    // The values rather than the indexes up to `length`, so that the work
    // depends on the number of values: `fieldArrayIndexLimit` may be lifted.
    const values = Object.values(container);
    if (Array.isArray(container) && values.length < container.length) {
      values.forEach((value, index) => (container[index] = value));
      container.length = values.length;
    }
    for (const key of Object.keys(container)) {
      let value = container[key];
      if (value instanceof IndexedItems) {
        value = value.toArray();
        container[key] = value;
      }
      if (typeof value === 'object' && value !== null) {
        pending.push(value);
      }
    }
  }
}
