import { Controller, Get, StreamableFile } from '@nestjs/common';
import { Observable } from 'rxjs';
import { AppService } from './app.service.js';
import { NonFile } from './non-file.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('file/stream')
  getFile(): StreamableFile {
    return this.appService.getReadStream();
  }

  @Get('file/buffer')
  getBuffer(): StreamableFile {
    return this.appService.getBuffer();
  }

  @Get('non-file/pipe-method')
  getNonFile(): NonFile {
    return this.appService.getNonFile();
  }

  @Get('raw/buffer')
  getRawBuffer(): Buffer {
    return this.appService.getRawBuffer();
  }

  @Get('raw/uint8array')
  getRawUint8Array(): Uint8Array {
    return this.appService.getRawUint8Array();
  }

  @Get('raw/arraybuffer')
  getRawArrayBuffer(): ArrayBufferLike {
    return this.appService.getRawArrayBuffer();
  }

  @Get('file/rxjs/stream')
  getRxJSFile(): Observable<StreamableFile> {
    return this.appService.getRxJSFile();
  }

  @Get('file/with/headers')
  getFileWithHeaders(): StreamableFile {
    return this.appService.getFileWithHeaders();
  }

  @Get('file/not/exist')
  getNonExistantFile(): StreamableFile {
    return this.appService.getFileThatDoesNotExist();
  }

  @Get('file/not/exist/malformed-type')
  getNonExistantFileWithMalformedType(): StreamableFile {
    return this.appService.getFileThatDoesNotExistWithMalformedType();
  }

  @Get('file/fails/midway')
  getFileThatFailsMidway(): StreamableFile {
    return this.appService.getFileThatFailsMidway();
  }

  @Get('/file/slow')
  getSlowFile(): StreamableFile {
    return this.appService.getSlowStream();
  }
}
