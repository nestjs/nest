import { Readable } from 'stream';
import { Logger } from '../../services/logger.service.js';
import { FileValidatorContext } from './file-validator-context.interface.js';
import { FileValidator } from './file-validator.interface.js';
import { IFile } from './interfaces/index.js';

const logger = new Logger('FileTypeValidator');

/**
 * The MIME types of XML documents: `text/xml` and the ones with the "+xml"
 * suffix (e.g. `image/svg+xml`).
 */
const XML_MIME_TYPE_REGEX = /^text\/xml$|\+xml$/i;

type FileTypeValidatorContext = FileValidatorContext<
  Omit<FileTypeValidatorOptions, 'errorMessage'>
>;

export type FileTypeValidatorOptions = {
  /**
   * Expected file type(s) for validation. Can be a string (MIME type)
   * or a regular expression to match multiple types.
   *
   * A string matches a MIME type that contains it, up to the end of a name:
   * 'image/png' or 'png' matches 'image/png', and 'audio/wav' does not match
   * 'audio/wavpack'.
   *
   * @example
   * // Match a single MIME type
   * fileType: 'image/png'
   *
   * @example
   * // Match multiple types using RegExp
   * fileType: /^image\/(png|jpeg)$/
   */
  fileType: string | RegExp;

  /**
   * Custom error message displayed when file type validation fails
   * Can be provided as a static string, or as a factory function
   * that receives the validation context (file and validator configuration)
   * and returns a dynamic error message.
   *
   * @example
   * // Static message
   * new FileTypeValidator({ fileType: 'image/png', errorMessage: 'Only PNG allowed' })
   *
   * @example
   * // Dynamic message based on file object and validator configuration
   * new FileTypeValidator({
   *   fileType: 'image/png',
   *   errorMessage: ctx => `Received file type '${ctx.file?.mimetype}', but expected '${ctx.config.fileType}'`
   * })
   */
  errorMessage?: string | ((ctx: FileTypeValidatorContext) => string);

  /**
   * If `true`, the validator will skip the magic numbers validation.
   * This can be useful when you can't identify some files as there are no common magic numbers available for some file types.
   * @default false
   */
  skipMagicNumbersValidation?: boolean;

  /**
   * If `true`, and magic number check fails, fallback to mimetype comparison.
   * This includes a file detected only as XML whose mimetype is an XML one
   * (e.g. `image/svg+xml`).
   * @default false
   */
  fallbackToMimetype?: boolean;

  /**
   * If `true`, replaces the client-provided mimetype with the mimetype
   * detected from the file content using magic number validation.
   *
   * @default false
   */
  overrideMimeType?: boolean;
};

/**
 * Defines the built-in FileTypeValidator. It validates incoming files by examining
 * their magic numbers using the file-type package, providing more reliable file type validation
 * than just checking the mimetype string.
 *
 * @see [File Validators](https://docs.nestjs.com/techniques/file-upload#validators)
 *
 * @publicApi
 */
export class FileTypeValidator extends FileValidator<
  FileTypeValidatorOptions,
  IFile
> {
  /**
   * The type detected from the content of each validated file (`null` when
   * none was), so that the error message can report the type that was
   * actually checked rather than the one the client declared. Keyed by file,
   * as the validator is shared by concurrent uploads.
   */
  private readonly detectedMimeTypes = new WeakMap<IFile, string | null>();

  buildErrorMessage(file?: IFile): string {
    const { errorMessage, ...config } = this.validationOptions;

    if (errorMessage) {
      return typeof errorMessage === 'function'
        ? errorMessage({ file, config })
        : errorMessage;
    }

    /**
     * If the file content is not available (neither buffered, nor streamed, nor
     * read from the disk), and fallbackToMimetype is not enabled, we cannot
     * perform magic number validation, so we return a specific error message
     * indicating that validation could not be performed due to missing content.
     */
    if (
      file?.mimetype &&
      !file.buffer &&
      !file.stream &&
      !this.detectedMimeTypes.has(file) &&
      !this.validationOptions?.fallbackToMimetype &&
      !this.validationOptions?.skipMagicNumbersValidation
    ) {
      return `Validation failed (file buffer is not available; file type validation could not be performed; expected type is ${this.validationOptions.fileType})`;
    }

    const detectedMimeType = file && this.detectedMimeTypes.get(file);
    if (detectedMimeType) {
      return `Validation failed (current file type is ${detectedMimeType}, expected type is ${this.validationOptions.fileType})`;
    }
    if (
      detectedMimeType === null &&
      !this.validationOptions.fallbackToMimetype
    ) {
      return `Validation failed (file type could not be detected from its content; expected type is ${this.validationOptions.fileType})`;
    }

    if (file?.mimetype) {
      const baseMessage = `Validation failed (current file type is ${file.mimetype}, expected type is ${this.validationOptions.fileType})`;

      /**
       * If fallbackToMimetype is enabled, this means the validator failed to detect the file type
       * via magic number inspection (e.g. due to an unknown or too short buffer),
       * and instead used the mimetype string provided by the client as a fallback.
       *
       * This message clarifies that fallback logic was used, in case users rely on file signatures.
       */
      if (
        this.validationOptions.fallbackToMimetype &&
        !this.validationOptions.skipMagicNumbersValidation
      ) {
        return `${baseMessage} - magic number detection failed, used mimetype fallback`;
      }

      return baseMessage;
    }

    return `Validation failed (expected type is ${this.validationOptions.fileType})`;
  }

  async isValid(file?: IFile): Promise<boolean> {
    if (!this.validationOptions) {
      return true;
    }

    const isFileValid = !!file && 'mimetype' in file;

    // Skip magic number validation if set
    if (this.validationOptions.skipMagicNumbersValidation) {
      return isFileValid && this.matchesFileType(file.mimetype);
    }

    if (!isFileValid) return false;

    // With "fallbackToMimetype", a saved file is checked by its mimetype only:
    // the type detected for e.g. a valid .doc is "application/x-cfb".
    if (
      !file.buffer &&
      !file.stream &&
      (!file.path || this.validationOptions.fallbackToMimetype)
    ) {
      if (this.validationOptions.fallbackToMimetype) {
        return this.matchesFileType(file.mimetype);
      }
      return false;
    }

    try {
      const { fileTypeFromBuffer, fileTypeFromFile, fileTypeStream } =
        await import('file-type');
      let fileType: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
      if (file.buffer) {
        fileType = await fileTypeFromBuffer(file.buffer);
      } else if (!file.stream) {
        // A disk storage leaves nothing but the path of the saved file.
        fileType = await fileTypeFromFile(file.path!);
      } else {
        // Node.js 20 and 22 convert a stream that has failed already into an
        // empty one, which would hide the failure from the route handler.
        if (file.stream.errored) {
          throw file.stream.errored;
        }
        const stream = await fileTypeStream(Readable.toWeb(file.stream));
        file.stream = Readable.fromWeb(
          stream as unknown as Parameters<typeof Readable.fromWeb>[0],
        );
        // An unread upload is destroyed with an error, which would crash the
        // process without a listener. Whoever reads the stream still gets it.
        file.stream.on('error', () => {});
        fileType = stream.fileType;
      }
      this.detectedMimeTypes.set(file, fileType?.mime ?? null);

      if (fileType) {
        const declaredMimeType = file.mimetype;
        if (this.validationOptions.overrideMimeType) {
          file.mimetype = fileType.mime;
        }
        // Match detected mime type against allowed type
        if (this.matchesFileType(fileType.mime)) {
          return true;
        }
        // An XML declaration says that a file is XML, but not which kind, so an
        // SVG image that starts with one is detected as "application/xml".
        return (
          !!this.validationOptions.fallbackToMimetype &&
          fileType.mime === 'application/xml' &&
          XML_MIME_TYPE_REGEX.test(declaredMimeType) &&
          this.matchesFileType(declaredMimeType)
        );
      }

      /**
       * Fallback logic: If file-type cannot detect magic number (e.g. file too small),
       * Optionally fall back to mimetype string for compatibility.
       * This is useful for plain text, CSVs, or files without recognizable signatures.
       */
      if (this.validationOptions.fallbackToMimetype) {
        return this.matchesFileType(file.mimetype);
      }
      return false;
    } catch (error) {
      // The upload itself failed (e.g. it exceeded `limits.fileSize`), which
      // says nothing about the type of the file.
      if (!file.buffer && file.stream?.errored) {
        throw file.stream.errored;
      }
      // A path that cannot be read (e.g. the URL a remote storage has put there)
      // leaves the content unavailable rather than of an unknown type.
      if (file.buffer || file.stream) {
        this.detectedMimeTypes.set(file, null);
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      // Check for common ESM loading issues
      if (
        errorMessage.includes('ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING') ||
        errorMessage.includes('Cannot find module') ||
        errorMessage.includes('ERR_MODULE_NOT_FOUND')
      ) {
        logger.warn(
          `Failed to load the "file-type" package for magic number validation. ` +
            `If you are using Jest, run it with NODE_OPTIONS="--experimental-vm-modules". ` +
            `Error: ${errorMessage}`,
        );
      }

      // Fallback to mimetype if enabled
      if (this.validationOptions.fallbackToMimetype) {
        return this.matchesFileType(file.mimetype);
      }
      return false;
    }
  }

  private matchesFileType(mimetype: string): boolean {
    const { fileType } = this.validationOptions;
    // A missing or empty type (e.g. from an unset environment variable)
    // would match every MIME type as an empty pattern, so it matches none.
    if (fileType == null || fileType === '') {
      return false;
    }
    if (typeof fileType === 'string') {
      // A string is coerced into a RegExp by `String#match`, so MIME types holding
      // regex metacharacters (the `+` in `image/svg+xml`) never match themselves.
      if (mimetype === fileType) {
        return true;
      }
      // A string that ends in a letter or a digit must match up to the end
      // of a name, or "audio/wav" would accept "audio/wavpack" and
      // "font/woff" would accept "font/woff2".
      const suffix = /[a-z\d]$/i.test(fileType) ? '(?![\\w-])' : '';
      const escaped = fileType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return (
        !!mimetype.match(suffix ? `(?:${escaped})${suffix}` : escaped) ||
        (escaped !== fileType &&
          !!mimetype.match(suffix ? `(?:${fileType})${suffix}` : fileType))
      );
    }
    // Stateful expressions must start at zero for each file, without changing
    // the caller's lastIndex (the validator can be reused across uploads).
    return !!mimetype.match(new RegExp(fileType));
  }
}
