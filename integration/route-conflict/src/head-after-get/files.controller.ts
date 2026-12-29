import { Controller, Get, Head, Header } from '@nestjs/common';

@Controller('files')
export class FilesController {
  @Get(':id')
  download() {
    return { handler: 'download' };
  }

  @Head(':id')
  @Header('X-Handler', 'stat')
  stat() {}
}
