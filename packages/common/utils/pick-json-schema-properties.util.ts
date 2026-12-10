import { isObject } from './shared.utils.js';

const MAX_REF_DEPTH = 32;

function resolveRef(schema: any, root: any): any {
  for (let depth = 0; depth < MAX_REF_DEPTH; depth++) {
    const ref = schema?.$ref;
    if (typeof ref !== 'string') {
      return schema;
    }
    if (!ref.startsWith('#')) {
      return false;
    }
    schema = ref
      .slice(1)
      .split('/')
      .filter(Boolean)
      .reduce(
        (node, key) => node?.[key.replace(/~1/g, '/').replace(/~0/g, '~')],
        root,
      );
  }
  return false;
}

/**
 * Returns a copy of `value` with only the properties that the JSON Schema
 * declares. Values are not validated, only the keys are picked.
 *
 * An object or array whose shape the schema does not pin down (a union with
 * more than one object branch, `allOf`, tuples) is left out as `undefined`,
 * so that nothing undeclared gets through.
 */
export function pickJsonSchemaProperties(
  value: unknown,
  schema: unknown,
  root: unknown = schema,
): unknown {
  if (!isObject(value) || value instanceof Date) {
    return value;
  }
  const node = resolveRef(schema, root);
  if (node === true) {
    return value;
  }
  if (!isObject(node)) {
    return undefined;
  }
  const {
    anyOf,
    oneOf,
    allOf,
    items,
    prefixItems,
    properties,
    additionalProperties,
  } = node as Record<string, any>;

  const branches = anyOf ?? oneOf;
  if (Array.isArray(branches)) {
    const candidates = branches.filter(
      branch => resolveRef(branch, root)?.type !== 'null',
    );
    return candidates.length === 1
      ? pickJsonSchemaProperties(value, candidates[0], root)
      : undefined;
  }
  if (allOf || prefixItems) {
    return undefined;
  }

  if (Array.isArray(value)) {
    if (properties) {
      return undefined;
    }
    return items === undefined
      ? value
      : value.map(item => pickJsonSchemaProperties(item, items, root));
  }
  if (items !== undefined) {
    return undefined;
  }
  if (properties === undefined && additionalProperties === undefined) {
    if (Object.keys(node).length === 0) {
      return value;
    }
    return (node as Record<string, any>).type === 'object' ? {} : undefined;
  }

  const picked: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (key === '__proto__') {
      continue;
    }
    const property = (value as Record<string, unknown>)[key];
    if (properties && Object.hasOwn(properties, key)) {
      picked[key] = pickJsonSchemaProperties(property, properties[key], root);
    } else if (additionalProperties === true) {
      picked[key] = property;
    } else if (isObject(additionalProperties)) {
      picked[key] = pickJsonSchemaProperties(
        property,
        additionalProperties,
        root,
      );
    }
  }
  return picked;
}
