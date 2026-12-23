import type { Readable } from 'stream';

export interface IFile {
  mimetype: string;
  size: number;
  buffer?: Buffer;
  stream?: Readable;
}
