export const multerExceptions = {
  // from https://github.com/expressjs/multer/blob/master/lib/multer-error.js
  LIMIT_PART_COUNT: 'Too many parts',
  LIMIT_FILE_SIZE: 'File too large',
  LIMIT_FILE_COUNT: 'Too many files',
  LIMIT_FIELD_KEY: 'Field name too long',
  LIMIT_FIELD_VALUE: 'Field value too long',
  LIMIT_FIELD_COUNT: 'Too many fields',
  LIMIT_UNEXPECTED_FILE: 'Unexpected file field',
  MISSING_FIELD_NAME: 'Field name missing',
  LIMIT_FIELD_NESTING: 'Field name nesting too deep',
  LIMIT_FIELD_ARRAY_INDEX: 'Field name array index too large',
  INVALID_FIELD_NAME: 'Invalid field name',
  INVALID_FILE_NAME: 'Invalid file name',
  // STREAM_DESTROYED is left out on purpose: it is raised by the storage
  // engine after the file stream was destroyed, not by the request, so it
  // stays a 500.
};

/**
 * Defaults of the field name limits that multer leaves at `Infinity`, which
 * let a single small request build an arbitrarily deep `req.body`
 * (`fieldNestingDepth`) or arrays of arbitrary length (`fieldArrayIndexLimit`).
 * `5` is the nesting depth `qs` allows by default: each level a field name
 * adds makes another object or array for that field, so a deeper default
 * lets a small form build a far larger `req.body`. `1000` is the number of
 * parameters `body-parser` parses in the urlencoded bodies the
 * ExpressAdapter parses.
 */
export const DEFAULT_FIELD_NAME_LIMITS = {
  fieldNestingDepth: 5,
  fieldArrayIndexLimit: 1000,
} as const;

/**
 * Default of the number of parts (text fields and files) a multipart request
 * may have, which multer leaves at `Infinity`, so that a single request could
 * carry any number of fields and files. `1000` is the number of parts
 * `@fastify/multipart` accepts, and the number of parameters `body-parser`
 * parses in the urlencoded bodies the ExpressAdapter parses.
 */
export const DEFAULT_PARTS_LIMIT = 1000;

export const busboyExceptions = {
  // from https://github.com/mscdex/busboy/blob/master/lib/types/multipart.js
  MULTIPART_BOUNDARY_NOT_FOUND: 'Multipart: Boundary not found',
  MULTIPART_MALFORMED_PART_HEADER: 'Malformed part header',
  MULTIPART_UNEXPECTED_END_OF_FORM: 'Unexpected end of form',
  MULTIPART_UNEXPECTED_END_OF_FILE: 'Unexpected end of file',
  // from https://github.com/mscdex/busboy/blob/master/lib/index.js, followed
  // by the request's content type
  UNSUPPORTED_CONTENT_TYPE: 'Unsupported content type',
};
