import type { Readable } from 'stream';

export interface IFile {
  mimetype: string;
  size: number;
  buffer?: Buffer;
  stream?: Readable;
  /** Where a disk storage has saved the file. */
  path?: string;
}
