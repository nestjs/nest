import { IncomingMessage, OutgoingMessage } from 'http';

export const DEFAULT_REDACT_CENSOR = '[REDACTED]';

const CIRCULAR = '[Circular]';

/**
 * Returns a copy of the value in which the properties matching the paths are
 * replaced with the censor, or the value itself when nothing matched.
 */
export type Redactor = (value: unknown) => unknown;

/**
 * Creates a function that masks properties of logged values.
 *
 * - A path without dots (`password`) matches a property with that name at any
 *   depth.
 * - A dotted path (`user.password`) matches when the last keys leading to a
 *   property are those keys, at any depth. Array indices are not keys, so
 *   `users.password` also matches `{ users: [{ password }] }`.
 * - Keys are compared case-insensitively.
 * - A symbol key never matches, but its value is traversed (as
 *   `util.inspect()` prints the enumerable symbol keys).
 *
 * Plain objects, arrays, class instances, errors (including `cause`,
 * `AggregateError#errors` and the `error` and `suppressed` of a
 * `SuppressedError`), `Map`s, `Set`s, `Headers`, `URLSearchParams`,
 * `FormData`, `URL`s (their username, password and search params) and the
 * raw headers of Node.js HTTP messages (see `getRawHeaderKeys()`) are
 * traversed.
 * Only the objects on the way to a redacted property are copied; the rest is
 * returned as is, and the input is never mutated. A circular reference is
 * replaced with `"[Circular]"` (so the objects on the cycle are copied too). An
 * object that is referenced several times is traversed (and copied) once for
 * all the references a dotted path can't tell apart. If the value can't be
 * traversed (for example, a getter throws), the whole value is replaced with
 * the censor.
 *
 * @returns `undefined` when there is nothing to redact.
 */
export function createRedactor(
  paths: string[],
  censor: string = DEFAULT_REDACT_CENSOR,
): Redactor | undefined {
  const keys = new Set<string>();
  const dottedPaths: string[][] = [];
  for (const path of paths) {
    const segments = path
      .split('.')
      .map(segment => segment.trim().toLowerCase())
      .filter(segment => segment.length > 0);
    if (segments.length === 1) {
      keys.add(segments[0]);
    } else if (segments.length > 1) {
      dottedPaths.push(segments);
    }
  }
  if (keys.size === 0 && dottedPaths.length === 0) {
    return undefined;
  }
  // How many of the keys leading to an object the dotted paths can look at.
  const contextLength = Math.max(
    0,
    ...dottedPaths.map(segments => segments.length - 1),
  );
  // The keys that a dotted path compares with the keys leading to a
  // property. Any other key is never equal to one of them, so it is kept as
  // "" (which is never a segment): the cache keys built from the path are
  // then made of configured keys only, however long the keys of the logged
  // value are.
  const parentSegments = new Set(
    dottedPaths.flatMap(segments => segments.slice(0, -1)),
  );

  return (value: unknown) => {
    // Lower-cased keys from the root to the value being visited, or "" for a
    // key that no dotted path goes through.
    const path: string[] = [];
    // Objects on that path, to detect circular references.
    const ancestors: object[] = [];
    // What each visited object was replaced with, by the last keys leading to
    // it (a dotted path can match under some keys and not under others).
    // Otherwise, an object referenced many times would be traversed, and
    // copied, once per reference.
    const visited = new Map<string, Map<object, unknown>>();

    const isRedacted = (key: string): boolean => {
      if (keys.has(key)) {
        return true;
      }
      return dottedPaths.some(segments => {
        const last = segments.length - 1;
        if (segments[last] !== key || last > path.length) {
          return false;
        }
        for (let i = 1; i <= last; i++) {
          if (segments[last - i] !== path[path.length - i]) {
            return false;
          }
        }
        return true;
      });
    };

    // Each call starts with a fresh "path" and "ancestors", so an exception
    // (caught below) doesn't need to restore them.
    const visitProperty = (key: string | symbol, propertyValue: unknown) => {
      // "" is never a configured key, so a symbol key is not redacted and no
      // dotted path goes through it.
      const normalizedKey = typeof key === 'string' ? key.toLowerCase() : '';
      if (isRedacted(normalizedKey)) {
        return censor;
      }
      if (typeof propertyValue !== 'object' || propertyValue === null) {
        return propertyValue;
      }
      path.push(parentSegments.has(normalizedKey) ? normalizedKey : '');
      const redacted = visit(propertyValue);
      path.pop();
      return redacted;
    };

    // The headers in the raw headers of an HTTP message (see
    // `getRawHeaderKeys()`) are matched as the properties of an object under
    // `key` would be.
    const visitRawHeaders = (key: string, rawHeaders: string | string[]) => {
      const normalizedKey = key.toLowerCase();
      if (isRedacted(normalizedKey)) {
        return censor;
      }
      path.push(parentSegments.has(normalizedKey) ? normalizedKey : '');
      const redacted =
        typeof rawHeaders === 'string'
          ? redactHead(rawHeaders)
          : redactHeaderPairs(rawHeaders);
      path.pop();
      return redacted;
    };

    // "GET / HTTP/1.1\r\nAuthorization: Bearer abc\r\n...". The first line
    // is the request or status line.
    const redactHead = (head: string) => {
      const lines = head.split('\r\n');
      let changed = false;
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(':');
        if (
          colon > 0 &&
          isRedacted(lines[i].slice(0, colon).trim().toLowerCase())
        ) {
          lines[i] = `${lines[i].slice(0, colon)}: ${censor}`;
          changed = true;
        }
      }
      return changed ? lines.join('\r\n') : head;
    };

    // ["Authorization", "Bearer abc", "Host", "localhost", ...]
    const redactHeaderPairs = (pairs: string[]) => {
      let copy: string[] | undefined;
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        if (
          typeof pairs[i] === 'string' &&
          isRedacted(pairs[i].toLowerCase())
        ) {
          copy ??= [...pairs];
          copy[i + 1] = censor;
        }
      }
      return copy ?? pairs;
    };

    const visit = (current: unknown): unknown => {
      if (typeof current !== 'object' || current === null) {
        return current;
      }
      if (ancestors.includes(current)) {
        return CIRCULAR;
      }
      const context =
        contextLength > 0 ? JSON.stringify(path.slice(-contextLength)) : '';
      let results = visited.get(context);
      if (!results) {
        results = new Map();
        visited.set(context, results);
      }
      if (results.has(current)) {
        return results.get(current);
      }
      let redacted: unknown;
      ancestors.push(current);
      if (Array.isArray(current)) {
        redacted = redactArray(current);
      } else if (Object.getPrototypeOf(current) === Object.prototype) {
        redacted = redactObject(current);
      } else if (current instanceof Map) {
        redacted = redactMap(current);
      } else if (current instanceof Set) {
        redacted = redactSet(current);
      } else if (current instanceof URL) {
        redacted = redactUrl(current);
      } else if (isOpaque(current)) {
        redacted = current;
      } else if (getEntryListType(current)) {
        redacted = redactEntryList(current as EntryList);
      } else {
        redacted = redactObject(current, getRawHeaderKeys(current));
      }
      ancestors.pop();
      results.set(current, redacted);
      return redacted;
    };

    const redactArray = (array: unknown[]) => {
      let copy: unknown[] | undefined;
      for (const index of Object.keys(array)) {
        const item = array[index as unknown as number];
        const redacted = visit(item);
        if (!Object.is(redacted, item)) {
          copy ??= Object.assign(new Array(array.length), array);
          copy[index as unknown as number] = redacted;
        }
      }
      return copy ?? array;
    };

    const redactMap = (map: Map<unknown, unknown>) => {
      let changed = false;
      const entries: [unknown, unknown][] = [];
      for (const [key, entryValue] of map) {
        const redactedKey = typeof key === 'string' ? key : visit(key);
        const redactedValue =
          typeof key === 'string'
            ? visitProperty(key, entryValue)
            : visit(entryValue);
        changed ||=
          !Object.is(redactedKey, key) || !Object.is(redactedValue, entryValue);
        entries.push([redactedKey, redactedValue]);
      }
      return changed ? new Map(entries) : map;
    };

    const redactSet = (set: Set<unknown>) => {
      let changed = false;
      const values: unknown[] = [];
      for (const setValue of set) {
        const redacted = visit(setValue);
        changed ||= !Object.is(redacted, setValue);
        values.push(redacted);
      }
      return changed ? new Set(values) : set;
    };

    const redactEntryList = (list: EntryList) => {
      let changed = false;
      const entries: [string, unknown][] = [];
      for (const [key, entryValue] of list) {
        const redactedValue = visitProperty(key, entryValue);
        changed ||= !Object.is(redactedValue, entryValue);
        entries.push([key, redactedValue]);
      }
      if (!changed) {
        return list;
      }
      const EntryListType = getEntryListType(list)!;
      const copy = new EntryListType();
      try {
        for (const [key, entryValue] of entries) {
          // A file of a FormData keeps its name, as it is a File.
          copy.append(key, entryValue as string);
        }
      } catch {
        // `Headers` only takes Latin-1 values, which the censor may not be
        // ("••••"), so the entries are printed as a `Map` instead
        return new Map(entries);
      }
      return copy;
    };

    // A URL holds its parts in internal slots, as the entry lists do, so a
    // copy is built from its href with the redacted parts set again (and
    // percent-encoded by the URL, as any other text would be).
    const redactUrl = (url: URL) => {
      const credentials = (['username', 'password'] as const).filter(
        key => url[key] !== '' && visitProperty(key, url[key]) !== url[key],
      );
      const searchParams = visitProperty(
        'searchParams',
        url.searchParams,
      ) as URLSearchParams;
      if (credentials.length === 0 && searchParams === url.searchParams) {
        return url;
      }
      const copy = new URL(url.href);
      for (const key of credentials) {
        copy[key] = censor;
      }
      if (searchParams !== url.searchParams) {
        copy.search = searchParams.toString();
      }
      return copy;
    };

    // `rawHeaderKeys`: see `getRawHeaderKeys()`
    const redactObject = (object: object, rawHeaderKeys?: string[]) => {
      const source = object as Record<string | symbol, unknown>;
      const keysToVisit: (string | symbol)[] = Object.keys(source);
      if (object instanceof Error) {
        // Non-enumerable, but part of the logged error ("error" and
        // "suppressed" are those of a SuppressedError).
        for (const key of ['cause', 'errors', 'error', 'suppressed']) {
          if (Object.hasOwn(object, key) && !keysToVisit.includes(key)) {
            keysToVisit.push(key);
          }
        }
      }
      // Printed by util.inspect(), and where Node.js keeps data such as the
      // outgoing headers of a request (the "request" of an Axios error).
      for (const symbol of Object.getOwnPropertySymbols(object)) {
        if (Object.prototype.propertyIsEnumerable.call(object, symbol)) {
          keysToVisit.push(symbol);
        }
      }

      let changes: Map<string | symbol, unknown> | undefined;
      for (const key of keysToVisit) {
        const original = source[key];
        const redacted =
          rawHeaderKeys?.includes(key as string) &&
          (typeof original === 'string' || Array.isArray(original))
            ? visitRawHeaders(key as string, original)
            : visitProperty(key, original);
        if (!Object.is(redacted, original)) {
          changes ??= new Map();
          changes.set(key, redacted);
        }
      }
      if (!changes) {
        return object;
      }
      if (Object.getPrototypeOf(object) === Object.prototype) {
        const copy: Record<string | symbol, unknown> = { ...source };
        for (const [key, redacted] of changes) {
          if (key === '__proto__') {
            // An assignment would call the "__proto__" setter.
            Object.defineProperty(copy, key, {
              value: redacted,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          } else {
            copy[key] = redacted;
          }
        }
        return copy;
      }
      // Keeps the prototype and the other properties (including the
      // non-enumerable "message" and "stack" of errors).
      const descriptors: Record<string | symbol, PropertyDescriptor> =
        Object.getOwnPropertyDescriptors(object);
      if (object instanceof Error && descriptors.stack?.get) {
        // V8 may define "stack" as an accessor that only works on the
        // original error.
        descriptors.stack = {
          value: object.stack,
          enumerable: descriptors.stack.enumerable,
          writable: true,
          configurable: true,
        };
      }
      for (const [key, redacted] of changes) {
        descriptors[key] = {
          value: redacted,
          enumerable: descriptors[key].enumerable,
          writable: true,
          configurable: true,
        };
      }
      return Object.create(Object.getPrototypeOf(object), descriptors);
    };

    try {
      return visit(value);
    } catch {
      return censor;
    }
  };
}

const OUTGOING_RAW_HEADER_KEYS = ['_header'];
const INCOMING_RAW_HEADER_KEYS = ['rawHeaders', 'rawTrailers'];

/**
 * The keys under which a Node.js HTTP message holds its headers as they were
 * sent or received, which `util.inspect()` prints along with the rest of the
 * message (e.g. the `request` of an Axios error): the head of an outgoing
 * message (a string), and the names and values of an incoming one (arrays).
 */
function getRawHeaderKeys(object: object): string[] | undefined {
  if (object instanceof OutgoingMessage) {
    return OUTGOING_RAW_HEADER_KEYS;
  }
  if (object instanceof IncomingMessage) {
    return INCOMING_RAW_HEADER_KEYS;
  }
  return undefined;
}

type EntryList = Headers | URLSearchParams | FormData;

/**
 * The classes that hold their entries in internal slots rather than in
 * properties, so that a copy must be built through their API. They are
 * printed with their entries, as `Map`s are.
 */
const ENTRY_LIST_TYPES: (new () => EntryList)[] = [
  Headers,
  URLSearchParams,
  FormData,
];

function getEntryListType(value: object): (new () => EntryList) | undefined {
  return ENTRY_LIST_TYPES.find(type => value instanceof type);
}

/**
 * Objects whose content isn't made of properties worth traversing.
 */
function isOpaque(value: object): boolean {
  return (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Promise ||
    value instanceof WeakMap ||
    value instanceof WeakSet ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}
