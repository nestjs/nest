import { Injectable, StreamableFile } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { createReadStream, readFileSync } from 'fs';
import { join } from 'path';
import { Observable, of } from 'rxjs';
import { Readable } from 'stream';
import { NonFile } from './non-file.js';

@Injectable()
export class AppService {
  // `randomBytes` has a max value of 2^31 -1. That's all this is
  private readonly MAX_BITES = Math.pow(2, 31) - 1;

  getReadStream(): StreamableFile {
    return new StreamableFile(
      createReadStream(join(process.cwd(), 'Readme.md')),
    );
  }

  getBuffer(): StreamableFile {
    return new StreamableFile(readFileSync(join(process.cwd(), 'Readme.md')));
  }

  getNonFile(): NonFile {
    return new NonFile('Hello world');
  }

  getRxJSFile(): Observable<StreamableFile> {
    return of(this.getReadStream());
  }

  getFileWithHeaders(): StreamableFile {
    const file = readFileSync(join(process.cwd(), 'Readme.md'));
    return new StreamableFile(
      createReadStream(join(process.cwd(), 'Readme.md')),
      {
        type: 'text/markdown',
        disposition: 'attachment; filename="Readme.md"',
        length: file.byteLength,
      },
    );
  }

  getFileThatDoesNotExist(): StreamableFile {
    return new StreamableFile(createReadStream('does-not-exist.txt'));
  }

  getFileThatDoesNotExistWithMalformedType(): StreamableFile {
    // e.g. a type built from a file name that has no extension
    return new StreamableFile(createReadStream('does-not-exist'), {
      type: 'image/',
    });
  }

  getFileWithInvalidDisposition(): StreamableFile {
    // e.g. a disposition built from a file name that holds a line break
    return new StreamableFile(
      createReadStream(join(process.cwd(), 'Readme.md')),
      { disposition: 'attachment; filename="read\nme.md"' },
    );
  }

  getFileThatFailsMidway(): StreamableFile {
    let reads = 0;
    const stream = new Readable({
      read() {
        if (reads++ === 0) {
          this.push('first chunk');
        } else {
          this.destroy(new Error('EIO: i/o error, read'));
        }
      },
    });
    return new StreamableFile(stream);
  }

  getSlowStream(): StreamableFile {
    const stream = new Readable();
    stream.push(Buffer.from(randomBytes(this.MAX_BITES)));
    // necessary for a `new Readable()`. Doesn't do anything
    stream._read = () => {};
    return new StreamableFile(stream);
  }
}
