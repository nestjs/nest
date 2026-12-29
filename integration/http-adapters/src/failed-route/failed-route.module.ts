import {
  Controller,
  Get,
  Header,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
} from '@nestjs/common';

@Controller()
class FailedRouteController {
  @Get('reports/:id')
  @Header('Content-Type', 'text/csv')
  @Header('Content-Disposition', 'attachment; filename="report.csv"')
  @Header('Cache-Control', 'no-store')
  report(@Param('id', ParseIntPipe) id: number) {
    if (id !== 1) {
      throw new NotFoundException('No such report');
    }
    return 'a,b';
  }

  @Get('compressed')
  @Header('Content-Encoding', 'gzip')
  compressed() {
    throw new NotFoundException('No such report');
  }

  @Get('missing-report')
  @Header('Content-Disposition', () => {
    throw new NotFoundException('No such report');
  })
  @Header('Content-Encoding', 'gzip')
  @Header('Cache-Control', 'no-store')
  missingReport() {
    return 'unreachable';
  }

  @Get('partial')
  @Header('Content-Language', 'de')
  @Header('Content-Range', 'bytes 0-2/3')
  partial() {
    throw new NotFoundException('No such report');
  }
}

@Module({ controllers: [FailedRouteController] })
export class FailedRouteModule {}
