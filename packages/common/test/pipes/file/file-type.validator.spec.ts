import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { IFile } from '../../../../common/pipes/file/interfaces/index.js';
import { PayloadTooLargeException } from '../../../exceptions/index.js';
import { FileTypeValidator } from '../../../pipes/index.js';

const pngBuffer = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44,
  0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
]);

const jpegBuffer = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);

const pdfBuffer = Buffer.from([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a,
]);

describe('FileTypeValidator', () => {
  describe('isValid', () => {
    it.each(['y', 'g', 'gy'])(
      'should isolate a regexp with %s flags between uploads',
      async flags => {
        const fileType = new RegExp('^image/png$', flags);
        fileType.lastIndex = 3;
        const validator = new FileTypeValidator({
          fileType,
          skipMagicNumbersValidation: true,
        });
        const file = { mimetype: 'image/png', size: 10 };
        for (let attempt = 0; attempt < 3; attempt++) {
          expect(await validator.isValid(file)).toBe(true);
          expect(
            await validator.isValid({ ...file, mimetype: 'image/jpeg' }),
          ).toBe(false);
        }
        expect(fileType.lastIndex).toBe(3);
      },
    );

    it.each([
      ['an empty', ''],
      ['an undefined', undefined],
    ])('should accept no file for %s file type', async (_, fileType) => {
      const file = {
        mimetype: 'image/png',
        size: pngBuffer.length,
        buffer: pngBuffer,
      };
      for (const options of [{}, { skipMagicNumbersValidation: true }]) {
        const validator = new FileTypeValidator({
          fileType: fileType as string,
          ...options,
        });
        expect(await validator.isValid(file)).toBe(false);
      }
    });

    it('should reuse a sticky regexp for magic number validation', async () => {
      const fileType = /^image\/png$/y;
      const validator = new FileTypeValidator({ fileType });
      const file = {
        mimetype: 'image/png',
        size: pngBuffer.length,
        buffer: pngBuffer,
      };
      const results = await Promise.all([
        validator.isValid(file),
        validator.isValid(file),
      ]);
      expect(results).toEqual([true, true]);
      expect(fileType.lastIndex).toBe(0);
    });

    describe('support file types', () => {
      async function testFileByMimeType(mimeType, fileData) {
        const fileTypeValidator = new FileTypeValidator({
          fileType: mimeType,
        });

        const requestFile = {
          mimetype: mimeType,
          buffer: fileData,
        } as IFile;

        expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
      }

      it('should be able to validate a JPEG file', () => {
        return testFileByMimeType('image/jpeg', jpegBuffer);
      });

      it('should be able to validate a PNG file', () => {
        return testFileByMimeType('image/png', pngBuffer);
      });

      it('should validate a readable stream without consuming its contents', async () => {
        const fileTypeValidator = new FileTypeValidator({
          fileType: 'image/png',
        });
        const requestFile: IFile = {
          mimetype: 'image/png',
          size: pngBuffer.length,
          stream: Readable.from([pngBuffer]),
        };

        expect(await fileTypeValidator.isValid(requestFile)).toBe(true);

        const chunks: Buffer[] = [];
        for await (const chunk of requestFile.stream!) {
          chunks.push(chunk);
        }
        expect(Buffer.concat(chunks)).toEqual(pngBuffer);
      });

      it('should leave an error of an unread stream to whoever reads it', async () => {
        const fileTypeValidator = new FileTypeValidator({
          fileType: 'image/png',
        });
        const source = new Readable({ read() {} });
        source.push(Buffer.concat([pngBuffer, Buffer.alloc(4100)]));
        const requestFile: IFile = {
          mimetype: 'image/png',
          size: pngBuffer.length,
          stream: source,
        };

        expect(await fileTypeValidator.isValid(requestFile)).toBe(true);

        const err = new Error('discarded');
        const closed = new Promise(resolve =>
          requestFile.stream!.once('close', resolve),
        );
        source.destroy(err);
        await closed;

        await expect(
          (async () => {
            for await (const _ of requestFile.stream!) {
            }
          })(),
        ).rejects.toThrow(err);
      });

      describe.each([{}, { fallbackToMimetype: true }])(
        'when the stream fails with %o',
        options => {
          const tooLarge = new PayloadTooLargeException('File too large');

          const createFile = (stream: Readable): IFile => ({
            mimetype: 'image/png',
            size: pngBuffer.length,
            stream: stream.on('error', () => {}),
          });

          it('should throw the error of a stream that failed before the validation', async () => {
            const source = new Readable({ read() {} });
            source.push(pngBuffer);
            const requestFile = createFile(source);
            source.destroy(tooLarge);

            await expect(
              new FileTypeValidator({
                fileType: 'image/png',
                ...options,
              }).isValid(requestFile),
            ).rejects.toBe(tooLarge);
          });

          it('should throw the error of a stream that fails during the validation', async () => {
            const source = new Readable({
              read() {
                this.push(pngBuffer);
                this.destroy(tooLarge);
              },
            });

            await expect(
              new FileTypeValidator({
                fileType: 'image/png',
                ...options,
              }).isValid(createFile(source)),
            ).rejects.toBe(tooLarge);
          });
        },
      );
    });

    it('should return true when the file buffer matches the specified file extension', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'jpeg',
      });

      const requestFile = {
        mimetype: 'image/jpeg',
        buffer: jpegBuffer,
      } as IFile;
      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return true when the file buffer matches the specified regexp', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: /^image\//,
      });

      const jpegBuffer = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
      ]);
      const requestFile = {
        mimetype: 'image/jpeg',
        buffer: jpegBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when the file buffer does not match the specified type', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });

      const pngBuffer = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const requestFile = {
        mimetype: 'image/jpeg', // Spoofed mimetype
        buffer: pngBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return false when the file buffer does not match the specified file extension', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'jpeg',
      });

      const pngBuffer = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const requestFile = {
        mimetype: 'image/png',
        buffer: pngBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return false when no buffer is provided', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });

      const requestFile = {
        mimetype: 'image/jpeg',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return false when no file is provided', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });

      expect(await fileTypeValidator.isValid()).toBe(false);
    });

    it('should return false when no buffer is provided', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });

      const requestFile = {
        mimetype: 'image/jpeg',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return true when the file buffer matches the specified regexp', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: /^image\//,
      });

      const jpegBuffer = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
      ]);
      const requestFile = {
        mimetype: 'image/jpeg',
        buffer: jpegBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when no validation options are provided', async () => {
      const fileTypeValidator = new FileTypeValidator({} as any);
      const jpegBuffer = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
      ]);
      const requestFile = {
        mimetype: 'image/jpeg',
        buffer: jpegBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should skip magic numbers validation when the skipMagicNumbersValidation is true', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
        skipMagicNumbersValidation: true,
      });

      const requestFile = {
        mimetype: 'image/jpeg',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return true when the mimetype contains regex metacharacters and matches the expected type', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/svg+xml',
        skipMagicNumbersValidation: true,
      });

      const requestFile = {
        mimetype: 'image/svg+xml',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when the mimetype contains regex metacharacters and does not match the expected type', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/svg+xml',
        skipMagicNumbersValidation: true,
      });

      const requestFile = {
        mimetype: 'image/png',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it.each([
      ['audio/wav', 'audio/wavpack'],
      ['wav', 'audio/wavpack'],
      ['font/woff', 'font/woff2'],
      ['video/3gpp', 'video/3gpp2'],
      ['image/heic', 'image/heic-sequence'],
      [
        'application/vnd.oasis.opendocument.text',
        'application/vnd.oasis.opendocument.text-template',
      ],
      ['svg+xml', 'image/svg+xml-extra'],
      ['application/ld+json', 'application/ld+json-seq'],
    ])(
      'should return false when %s is only the start of a name in %s',
      async (fileType, mimetype) => {
        const fileTypeValidator = new FileTypeValidator({
          fileType,
          skipMagicNumbersValidation: true,
        });

        expect(await fileTypeValidator.isValid({ mimetype } as IFile)).toBe(
          false,
        );
      },
    );

    it.each([
      ['audio/wav', 'audio/wav'],
      ['jpeg', 'image/jpeg'],
      ['image', 'image/png'],
      ['image/', 'image/png'],
      ['svg', 'image/svg+xml'],
      ['svg+xml', 'image/svg+xml'],
      ['application/ld+json', 'application/ld+json; charset=utf-8'],
      ['application/manifest+json', 'application/manifest+json; charset=utf-8'],
      ['text/plain', 'text/plain; charset=utf-8'],
      ['audio/ogg', 'audio/ogg; codecs=opus'],
      [
        'application/vnd.openxmlformats-officedocument',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      ['.(png|jpeg|jpg)', 'image/png'],
      ['image/(png|jpe?g)', 'image/jpeg'],
    ])('should return true when %s matches %s', async (fileType, mimetype) => {
      const fileTypeValidator = new FileTypeValidator({
        fileType,
        skipMagicNumbersValidation: true,
      });

      expect(await fileTypeValidator.isValid({ mimetype } as IFile)).toBe(true);
    });

    it('should return false when a WavPack file is uploaded for "audio/wav"', async () => {
      const buffer = Buffer.alloc(32);
      buffer.write('wvpk', 0, 'latin1');
      buffer.writeUInt32LE(24, 4);
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'audio/wav',
      });

      const requestFile = {
        mimetype: 'audio/wav',
        size: buffer.length,
        buffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return true when fallbackToMimetype is enabled and the mimetype contains regex metacharacters', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'application/ld+json',
        fallbackToMimetype: true,
      });

      const requestFile = {
        mimetype: 'application/ld+json',
        buffer: Buffer.from('{}'),
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return true when fallbackToMimetype is enabled and the mimetype has metacharacters and parameters', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'application/ld+json',
        fallbackToMimetype: true,
      });

      const requestFile = {
        mimetype: 'application/ld+json; charset=utf-8',
        buffer: Buffer.from('{}'),
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when the file buffer does not match any known type', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'unknown/type',
      });

      const unknownBuffer = Buffer.from([
        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
      ]);
      const requestFile = {
        mimetype: 'unknown/type',
        buffer: unknownBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return false when the buffer is empty', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });

      const emptyBuffer = Buffer.from([]);
      const requestFile = {
        mimetype: 'image/jpeg',
        buffer: emptyBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return true when fallbackToMimetype is enabled and mimetype matches', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'text/plain',
        fallbackToMimetype: true,
      });

      const shortText = Buffer.from('ok');
      const requestFile = {
        mimetype: 'text/plain',
        buffer: shortText,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when fallbackToMimetype is enabled but mimetype does not match', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'application/json',
        fallbackToMimetype: true,
      });

      const shortText = Buffer.from('ok');
      const requestFile = {
        mimetype: 'text/plain',
        buffer: shortText,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    describe('when the file starts with an XML declaration', () => {
      const createFile = (mimetype: string) =>
        ({
          mimetype,
          buffer: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          ),
        }) as IFile;

      it.each([
        ['image/svg+xml', 'image/svg+xml'],
        ['svg+xml', 'image/svg+xml'],
        ['text/xml', 'text/xml'],
        [/^image\/(png|svg\+xml)$/, 'image/svg+xml'],
        ['application/xml', 'image/svg+xml'],
      ])(
        'should return true for %s when fallbackToMimetype is enabled and the mimetype is %s',
        async (fileType, mimetype) => {
          const validator = new FileTypeValidator({
            fileType,
            fallbackToMimetype: true,
          });

          expect(await validator.isValid(createFile(mimetype))).toBe(true);
        },
      );

      it('should return false when the mimetype is not an XML one', async () => {
        const validator = new FileTypeValidator({
          fileType: 'image/png',
          fallbackToMimetype: true,
        });

        expect(await validator.isValid(createFile('image/png'))).toBe(false);
      });

      it('should return false when the mimetype is another XML one', async () => {
        const validator = new FileTypeValidator({
          fileType: 'image/svg+xml',
          fallbackToMimetype: true,
        });

        expect(await validator.isValid(createFile('text/xml'))).toBe(false);
      });

      it('should return false when fallbackToMimetype is disabled', async () => {
        const validator = new FileTypeValidator({ fileType: 'image/svg+xml' });

        expect(await validator.isValid(createFile('image/svg+xml'))).toBe(
          false,
        );
      });
    });

    it('should return false when the content is detected as another type, even if its mimetype is an XML one', async () => {
      const validator = new FileTypeValidator({
        fileType: 'image/svg+xml',
        fallbackToMimetype: true,
      });
      const requestFile = {
        mimetype: 'image/svg+xml',
        buffer: Buffer.from('%PDF-1.7'),
      } as IFile;

      expect(await validator.isValid(requestFile)).toBe(false);
    });

    it('should return true when no buffer is provided but fallbackToMimetype is enabled and mimetype matches', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
        fallbackToMimetype: true,
      });

      const requestFile = {
        mimetype: 'image/jpeg', // matches
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
    });

    it('should return false when no buffer is provided and fallbackToMimetype is enabled but mimetype does not match', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
        fallbackToMimetype: true,
      });

      const requestFile = {
        mimetype: 'image/png',
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });
  });

  describe('files saved by a disk storage', () => {
    let directory: string;

    const save = async (
      name: string,
      content: Buffer | string,
      mimetype: string,
    ): Promise<IFile> => {
      const path = join(directory, name);
      await writeFile(path, content);
      return { mimetype, size: content.length, path };
    };

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), 'nest-file-type-'));
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it('should return true when the content of the saved file matches the type', async () => {
      const validator = new FileTypeValidator({ fileType: 'image/png' });
      const file = await save('upload', pngBuffer, 'image/png');

      expect(await validator.isValid(file)).toBe(true);
    });

    it('should reject a saved file whose content is not of the declared type', async () => {
      const validator = new FileTypeValidator({ fileType: 'image/png' });
      const file = await save('upload', pdfBuffer, 'image/png');

      expect(await validator.isValid(file)).toBe(false);
      expect(validator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is application/pdf, expected type is image/png)',
      );
    });

    it('should check a saved file by its mimetype when fallbackToMimetype is enabled', async () => {
      const validator = new FileTypeValidator({
        fileType: 'application/msword',
        fallbackToMimetype: true,
      });
      // Every .doc starts with this signature, detected as "application/x-cfb"
      const doc = Buffer.from('d0cf11e0a1b11ae1', 'hex');
      const file = await save('upload', doc, 'application/msword');

      expect(await validator.isValid(file)).toBe(true);
    });

    it('should fall back to the mimetype when the content has no known signature', async () => {
      const validator = new FileTypeValidator({
        fileType: 'text/csv',
        fallbackToMimetype: true,
      });
      const file = await save('upload', 'a,b,c', 'text/csv');

      expect(await validator.isValid(file)).toBe(true);
    });

    it('should report that the type could not be detected from the saved file', async () => {
      const validator = new FileTypeValidator({ fileType: 'text/csv' });
      const file = await save('upload', 'a,b,c', 'text/csv');

      expect(await validator.isValid(file)).toBe(false);
      expect(validator.buildErrorMessage(file)).toBe(
        'Validation failed (file type could not be detected from its content; expected type is text/csv)',
      );
    });

    it('should override the mimetype with the one detected from the saved file', async () => {
      const validator = new FileTypeValidator({
        fileType: 'image/png',
        overrideMimeType: true,
      });
      const file = await save('upload', pngBuffer, 'image/jpeg');

      expect(await validator.isValid(file)).toBe(true);
      expect(file.mimetype).toBe('image/png');
    });

    describe('when the path cannot be read', () => {
      const file: IFile = {
        mimetype: 'image/png',
        size: 1,
        path: 'https://storage.example.com/upload.png',
      };

      it('should report that the content is not available', async () => {
        const validator = new FileTypeValidator({ fileType: 'image/png' });

        expect(await validator.isValid(file)).toBe(false);
        expect(validator.buildErrorMessage(file)).toBe(
          'Validation failed (file buffer is not available; file type validation could not be performed; expected type is image/png)',
        );
      });

      it('should fall back to the mimetype when fallbackToMimetype is enabled', async () => {
        const validator = new FileTypeValidator({
          fileType: 'image/png',
          fallbackToMimetype: true,
        });

        expect(await validator.isValid(file)).toBe(true);
      });
    });
  });

  describe('buildErrorMessage', () => {
    it('should return a string with the format "Validation failed (expected type is #fileType)"', async () => {
      const fileType = 'image/jpeg';
      const fileTypeValidator = new FileTypeValidator({
        fileType,
      });

      expect(fileTypeValidator.buildErrorMessage()).toBe(
        `Validation failed (expected type is ${fileType})`,
      );
    });

    it('should include the file type in the error message when a file is provided', async () => {
      const currentFileType = 'image/png';
      const fileType = 'image/jpeg';
      const fileTypeValidator = new FileTypeValidator({
        fileType,
      });

      const file = { mimetype: currentFileType, buffer: pngBuffer } as IFile;

      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        `Validation failed (current file type is ${currentFileType}, expected type is ${fileType})`,
      );
    });

    it('should handle regexp file type in error message', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: /^image\//,
      });
      const file = { mimetype: 'application/pdf', buffer: pdfBuffer } as IFile;

      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        `Validation failed (current file type is application/pdf, expected type is /^image\\//)`,
      );
    });

    it('should handle file extension in error message', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'jpeg',
      });
      const file = { mimetype: 'image/png', buffer: pngBuffer } as IFile;

      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is image/png, expected type is jpeg)',
      );
    });

    it('should return a specific error message when file buffer is not available and fallbackToMimetype is not enabled', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
        fallbackToMimetype: false,
      });

      const file = {
        mimetype: 'image/jpeg',
      } as IFile;

      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        `Validation failed (file buffer is not available; file type validation could not be performed; expected type is image/jpeg)`,
      );
    });

    it('should report the type detected from the content rather than the declared mimetype', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
      });
      const file = { mimetype: 'image/jpeg', buffer: pngBuffer } as IFile;

      expect(await fileTypeValidator.isValid(file)).toBe(false);
      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is image/png, expected type is image/jpeg)',
      );
    });

    it('should not claim a mimetype fallback when the type was detected from the content', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/jpeg',
        fallbackToMimetype: true,
      });
      const file = { mimetype: 'image/jpeg', buffer: pngBuffer } as IFile;

      expect(await fileTypeValidator.isValid(file)).toBe(false);
      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is image/png, expected type is image/jpeg)',
      );
    });

    it('should report that the type could not be detected from the content', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'text/plain',
      });
      const file = {
        mimetype: 'text/plain',
        buffer: Buffer.from('hi'),
      } as IFile;

      expect(await fileTypeValidator.isValid(file)).toBe(false);
      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (file type could not be detected from its content; expected type is text/plain)',
      );
    });

    it('should mention the mimetype fallback when the type could not be detected from the content', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'text/plain',
        fallbackToMimetype: true,
      });
      const file = {
        mimetype: 'text/csv',
        buffer: Buffer.from('hi'),
      } as IFile;

      expect(await fileTypeValidator.isValid(file)).toBe(false);
      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is text/csv, expected type is text/plain) - magic number detection failed, used mimetype fallback',
      );
    });

    it('should not claim a mimetype fallback when magic number validation is skipped', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'image/png',
        skipMagicNumbersValidation: true,
        fallbackToMimetype: true,
      });
      const file = { mimetype: 'image/jpeg', buffer: pngBuffer } as IFile;

      expect(await fileTypeValidator.isValid(file)).toBe(false);
      expect(fileTypeValidator.buildErrorMessage(file)).toBe(
        'Validation failed (current file type is image/jpeg, expected type is image/png)',
      );
    });

    it('should report the type detected for each file when the validator is shared', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'application/pdf',
      });
      const pngFile = {
        mimetype: 'application/pdf',
        buffer: pngBuffer,
      } as IFile;
      const jpegFile = {
        mimetype: 'application/pdf',
        buffer: jpegBuffer,
      } as IFile;

      await Promise.all([
        fileTypeValidator.isValid(pngFile),
        fileTypeValidator.isValid(jpegFile),
      ]);

      expect(fileTypeValidator.buildErrorMessage(pngFile)).toBe(
        'Validation failed (current file type is image/png, expected type is application/pdf)',
      );
      expect(fileTypeValidator.buildErrorMessage(jpegFile)).toBe(
        'Validation failed (current file type is image/jpeg, expected type is application/pdf)',
      );
    });

    it('should return false for text file with small buffer and correct mimetype but fail magic number validation', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'text/plain',
      });

      const textBuffer = Buffer.from('hi'); // too short to identify
      const requestFile = {
        mimetype: 'text/plain',
        buffer: textBuffer,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should fail validation for text/csv when magic number detection is enabled', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: 'text/csv',
        skipMagicNumbersValidation: false,
      });

      const csvFile = Buffer.from('name,age\nJohn,30');
      const requestFile = {
        mimetype: 'text/csv',
        buffer: csvFile,
      } as IFile;

      expect(await fileTypeValidator.isValid(requestFile)).toBe(false);
    });

    it('should return a static custom error message when the file type does not match', async () => {
      const expectedFileType = 'image/png';
      const actualFileType = 'text/csv';

      const fileTypeValidator = new FileTypeValidator({
        fileType: expectedFileType,
        errorMessage: 'invalid type',
      });
      const requestFile = { mimetype: actualFileType } as IFile;

      expect(fileTypeValidator.buildErrorMessage(requestFile)).toBe(
        'invalid type',
      );
    });

    it('should return a dynamic custom error message based on context when the file type does not match', async () => {
      const expectedFileType = 'image/png';
      const actualFileType = 'text/csv';

      const fileTypeValidator = new FileTypeValidator({
        fileType: expectedFileType,
        errorMessage: ctx =>
          `Received file type '${ctx.file?.mimetype}', but expected '${ctx.config.fileType}'.`,
      });
      const requestFile = { mimetype: actualFileType } as IFile;

      expect(fileTypeValidator.buildErrorMessage(requestFile)).toBe(
        `Received file type '${actualFileType}', but expected '${expectedFileType}'.`,
      );
    });
  });
  describe('overrideMimeType', () => {
    it('should override mimetype when overrideMimeType is enabled', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: /^image\/png$/,
        overrideMimeType: true,
      });

      const requestFile: IFile = {
        mimetype: 'image/jpeg',
        buffer: pngBuffer,
        size: pngBuffer.length,
      };

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
      expect(requestFile.mimetype).toBe('image/png');
    });

    it('should not override mimetype when overrideMimeType is disabled', async () => {
      const fileTypeValidator = new FileTypeValidator({
        fileType: /^image\/png$/,
      });

      const requestFile: IFile = {
        mimetype: 'image/jpeg',
        buffer: pngBuffer,
        size: pngBuffer.length,
      };

      expect(await fileTypeValidator.isValid(requestFile)).toBe(true);
      expect(requestFile.mimetype).toBe('image/jpeg');
    });
  });
});
