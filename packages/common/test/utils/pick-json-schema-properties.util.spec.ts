import { pickJsonSchemaProperties } from '../../utils/pick-json-schema-properties.util.js';

describe('pickJsonSchemaProperties', () => {
  const user = {
    type: 'object',
    properties: {
      id: { type: 'number' },
      email: { type: 'string', format: 'email' },
    },
    additionalProperties: false,
  };

  it('should keep the declared properties and drop the others', () => {
    expect(
      pickJsonSchemaProperties(
        { id: 1, email: 'not-an-email', password: 'secret' },
        user,
      ),
    ).toEqual({ id: 1, email: 'not-an-email' });
  });

  it('should drop undeclared properties when additionalProperties is not set', () => {
    const schema = { type: 'object', properties: { id: {} } };
    expect(pickJsonSchemaProperties({ id: 1, extra: 2 }, schema)).toEqual({
      id: 1,
    });
  });

  it('should pick through arrays and nested objects', () => {
    const schema = {
      type: 'object',
      properties: {
        items: { type: 'array', items: user },
        owner: { anyOf: [user, { type: 'null' }] },
      },
    };
    expect(
      pickJsonSchemaProperties(
        {
          items: [{ id: 1, token: 'a' }, { id: 2 }],
          owner: { id: 3, token: 'b' },
        },
        schema,
      ),
    ).toEqual({ items: [{ id: 1 }, { id: 2 }], owner: { id: 3 } });
  });

  it('should follow local references', () => {
    const schema = {
      type: 'array',
      items: { $ref: '#/$defs/User' },
      $defs: { User: user },
    };
    expect(pickJsonSchemaProperties([{ id: 1, token: 'a' }], schema)).toEqual([
      { id: 1 },
    ]);
  });

  it('should keep additional properties the schema allows', () => {
    expect(
      pickJsonSchemaProperties(
        { id: 1, extra: 2 },
        { type: 'object', properties: { id: {} }, additionalProperties: true },
      ),
    ).toEqual({ id: 1, extra: 2 });
    expect(
      pickJsonSchemaProperties(
        { a: { id: 1, token: 'x' } },
        { type: 'object', additionalProperties: user },
      ),
    ).toEqual({ a: { id: 1 } });
  });

  it('should leave out an object the schema does not pin down', () => {
    const schema = {
      type: 'object',
      properties: {
        pet: { anyOf: [user, { type: 'object', properties: { name: {} } }] },
        pair: { type: 'array', prefixItems: [user, user] },
        id: { type: 'number' },
      },
    };
    expect(
      pickJsonSchemaProperties(
        { pet: { id: 1 }, pair: [{ id: 1 }, { id: 2 }], id: 1 },
        schema,
      ),
    ).toEqual({ pet: undefined, pair: undefined, id: 1 });
  });

  it('should return primitives, dates and values of an empty schema as they are', () => {
    const date = new Date();
    const value = { any: 'thing' };
    expect(pickJsonSchemaProperties('text', user)).toBe('text');
    expect(pickJsonSchemaProperties(null, user)).toBeNull();
    expect(pickJsonSchemaProperties(date, { type: 'string' })).toBe(date);
    expect(pickJsonSchemaProperties(value, {})).toBe(value);
    expect(pickJsonSchemaProperties(value, true)).toBe(value);
  });
});
