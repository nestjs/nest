import { IFile } from './interfaces/index.js';

/**
 * Interface describing FileValidators, which can be added to a ParseFilePipe
 *
 * @see {ParseFilePipe}
 * @publicApi
 */
export abstract class FileValidator<
  TValidationOptions = Record<string, any>,
  TFile extends IFile = IFile,
> {
  constructor(protected readonly validationOptions: TValidationOptions) {}

  /**
   * Indicates if this file should be considered valid, according to the options passed in the constructor.
   *
   * `ParseFilePipe` calls it once for each file: for an array of files, and
   * for the files grouped by field name that `FileFieldsInterceptor` sets
   * (`{ avatar: [file], documents: [file, file] }`) as well. The field of a
   * file is in its `fieldname`.
   * @param file the file from the request object
   */
  abstract isValid(
    file?: TFile | TFile[] | Record<string, TFile[]>,
  ): boolean | Promise<boolean>;

  /**
   * Builds an error message in case the validation fails.
   * @param file the file from the request object
   */
  abstract buildErrorMessage(file: any): string;
}
