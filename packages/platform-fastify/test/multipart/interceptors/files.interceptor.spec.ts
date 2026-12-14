import { BadRequestException, type CallHandler } from '@nestjs/common';
import { of } from 'rxjs';
import { FilesInterceptor } from '../../../multipart/interceptors/files.interceptor.js';
import { MultipartError } from '../../../multipart/multipart/multipart.error.js';
import {
  createContext,
  createFakeRequest,
  file,
  jsonField,
  parseAhead,
} from '../fake-request.js';

describe('FilesInterceptor', () => {
  const handler: CallHandler = { handle: () => of('test') };

  it('should return metatype with expected structure', () => {
    const targetClass = FilesInterceptor('file');
    expect(targetClass.prototype.intercept).not.toBeUndefined();
  });

  it('should populate req.files with an array', async () => {
    const target = new (FilesInterceptor('docs', 2))();
    const req = createFakeRequest([file('docs', 'one'), file('docs', 'two')]);
    await target.intercept(createContext(req), handler);

    expect(req.files.map((f: any) => f.buffer.toString())).toEqual([
      'one',
      'two',
    ]);
    expect(req.file).toBeUndefined();
  });

  it('should reject files over maxCount and remove the stored ones', async () => {
    const storage = {
      _handleFile: vi.fn((_req, incoming, cb) => {
        incoming.stream.resume();
        incoming.stream.once('end', () => cb(null, { size: 1 }));
      }),
      _removeFile: vi.fn((_req, _file, cb) => cb(null)),
    };
    const target = new (FilesInterceptor('docs', 1, { storage }))();
    const req = createFakeRequest([file('docs'), file('docs')]);

    await expect(target.intercept(createContext(req), handler)).rejects.toEqual(
      new BadRequestException('Unexpected file field - docs', {
        cause: new MultipartError('LIMIT_UNEXPECTED_FILE', 'docs'),
      }),
    );
    expect(storage._removeFile).toHaveBeenCalledTimes(1);
    expect(req.raw.unpipe).toHaveBeenCalled();
  });

  it('should count the JSON fields parsed while a file is being stored', async () => {
    const value = { s: 'x'.repeat(600 * 1024) };
    const storage = {
      _handleFile: vi.fn((req, incoming, cb) => {
        parseAhead(req, [jsonField('a', value)]);
        expect(req.raw.unpipe).not.toHaveBeenCalled();
        parseAhead(req, [jsonField('b', value)]);
        expect(req.raw.unpipe).toHaveBeenCalled();
        incoming.stream.resume();
        incoming.stream.once('end', () => cb(null, { size: 1 }));
      }),
      _removeFile: vi.fn((_req, _file, cb) => cb(null)),
    };
    const target = new (FilesInterceptor('docs', 2, { storage }))();
    const req = createFakeRequest([file('docs'), file('docs')], {
      parsesAhead: true,
    });

    await expect(target.intercept(createContext(req), handler)).rejects.toEqual(
      new BadRequestException('JSON field values too large - b', {
        cause: new MultipartError('LIMIT_JSON_FIELDS_SIZE', 'b'),
      }),
    );
    // Parts that were parsed before the limit was exceeded are left unread
    expect(storage._handleFile).toHaveBeenCalledTimes(1);
    expect(storage._removeFile).toHaveBeenCalledTimes(1);
  });

  it('should not look at the fields parsed for every chunk of the body', async () => {
    const storage = {
      _handleFile: vi.fn((req, incoming, cb) => {
        const value = { s: 'x'.repeat(2 * 1024 * 1024) };
        parseAhead(req, [jsonField('a', value)], 64 * 1024 - 1);
        expect(req.raw.unpipe).not.toHaveBeenCalled();
        parseAhead(req, [], 1);
        expect(req.raw.unpipe).toHaveBeenCalled();
        incoming.stream.resume();
        incoming.stream.once('end', () => cb(null, { size: 1 }));
      }),
      _removeFile: vi.fn((_req, _file, cb) => cb(null)),
    };
    const target = new (FilesInterceptor('docs', 2, { storage }))();
    const req = createFakeRequest([file('docs')], { parsesAhead: true });

    await expect(target.intercept(createContext(req), handler)).rejects.toEqual(
      new BadRequestException('JSON field values too large - a', {
        cause: new MultipartError('LIMIT_JSON_FIELDS_SIZE', 'a'),
      }),
    );
  });

  it('should reject every file when maxCount is NaN, as multer does', async () => {
    const target = new (FilesInterceptor('docs', NaN))();
    const req = createFakeRequest([file('docs')]);

    await expect(target.intercept(createContext(req), handler)).rejects.toEqual(
      new BadRequestException('Unexpected file field - docs', {
        cause: new MultipartError('LIMIT_UNEXPECTED_FILE', 'docs'),
      }),
    );
  });
});
