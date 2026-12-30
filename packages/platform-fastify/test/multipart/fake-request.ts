import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import { PassThrough, Readable } from 'stream';

export interface FakePart {
  type: 'file' | 'field';
  fieldname: string;
  filename?: string;
  /** A string, or what @fastify/multipart parsed out of a JSON field. */
  value?: unknown;
  /**
   * Of a field: `application/json` for one the plugin parsed as JSON. Of a
   * file: what precedes the parameters of its Content-Type.
   */
  mimetype?: string;
  content?: string;
  truncated?: boolean;
  fieldnameTruncated?: boolean;
  valueTruncated?: boolean;
  /**
   * The client disconnects while this file is being uploaded: the stream is
   * destroyed (without an error) after `content`, and the parts iterator
   * then fails, as @fastify/multipart does.
   */
  aborted?: boolean;
  /**
   * With `aborted`, destroys the stream with the error the parts iterator
   * then fails with, as @fastify/multipart does since 10.1.7.
   */
  abortedWithError?: boolean;
}

/**
 * The methods @fastify/multipart decorates the request prototype with, which
 * `@UploadedFile()` / `@UploadedFiles()` would read if left unshadowed.
 */
const decoratedRequest = {
  file() {},
  files() {},
};

function createFileStream(part: FakePart, abortError: Error) {
  const chunk = Buffer.from(part.content ?? '');
  if (!part.aborted) {
    return Readable.from([chunk]);
  }
  const stream = new Readable({ read() {} });
  stream.push(chunk);
  setImmediate(() =>
    stream.destroy(part.abortedWithError ? abortError : undefined),
  );
  return stream;
}

/**
 * A stand-in for a Fastify request decorated by @fastify/multipart: `parts()`
 * yields the given parts, each file backed by a stream with `content`.
 */
export function createFakeRequest(
  parts: FakePart[],
  { multipart = true, plugin = true, parsesAhead = false } = {},
) {
  const raw = Object.assign(new PassThrough(), {
    unpipe: vi.fn(),
  });
  raw.end();
  const req: any = Object.create(plugin ? decoratedRequest : {});
  req.raw = raw;
  // What the plugin keeps of all the parts it has parsed, keyed by field
  // name, and lets every part refer to: `parseAhead()` fills it.
  const parsedFields: Record<string, FakePart> | undefined = parsesAhead
    ? {}
    : undefined;
  req.parsedFields = parsedFields;
  if (plugin) {
    req.isMultipart = () => multipart;
    req.parts = vi.fn(() =>
      (async function* () {
        for (const part of parts) {
          if (part.type === 'field') {
            yield {
              type: 'field',
              fieldname: part.fieldname,
              value: part.value,
              mimetype: part.mimetype ?? 'text/plain',
              encoding: '7bit',
              fieldnameTruncated: !!part.fieldnameTruncated,
              valueTruncated: !!part.valueTruncated,
              fields: parsedFields,
            };
            continue;
          }
          const abortError = Object.assign(
            new Error('the request was closed'),
            { code: 'FST_MP_PREMATURE_CLOSE' },
          );
          const file = Object.assign(createFileStream(part, abortError), {
            truncated: !!part.truncated,
          });
          // @fastify/multipart always listens for file stream errors.
          file.on('error', () => undefined);
          yield {
            type: 'file',
            fieldname: part.fieldname,
            filename: part.filename,
            encoding: '7bit',
            mimetype: part.mimetype ?? 'text/plain',
            file,
            fields: parsedFields,
          };
          // As @fastify/multipart does: the next part is produced only once
          // the current file stream has been consumed.
          if (!file.readableEnded && !file.closed) {
            await new Promise(resolve => file.once('close', resolve));
          }
          if (part.aborted) {
            throw abortError;
          }
        }
      })(),
    );
  }
  return req;
}

export function createContext(req: any, reply: any = {}) {
  return new ExecutionContextHost([req, reply]);
}

export const file = (
  fieldname: string,
  content = 'data',
  filename = `${fieldname}.txt`,
): FakePart => ({ type: 'file', fieldname, filename, content });

export const field = (fieldname: string, value: string): FakePart => ({
  type: 'field',
  fieldname,
  value,
});

/** A field sent as `application/json`, which @fastify/multipart parses. */
export const jsonField = (fieldname: string, value: unknown): FakePart => ({
  type: 'field',
  fieldname,
  value,
  mimetype: 'application/json',
});

/**
 * Plays @fastify/multipart parsing `parts` (fields) from `size` bytes of the
 * body before the parts iterator gets to them. Needs a request created with
 * `parsesAhead`.
 */
export function parseAhead(req: any, parts: FakePart[], size = 64 * 1024) {
  for (const part of parts) {
    req.parsedFields[part.fieldname] = part;
  }
  req.raw.emit('data', Buffer.alloc(size));
}
