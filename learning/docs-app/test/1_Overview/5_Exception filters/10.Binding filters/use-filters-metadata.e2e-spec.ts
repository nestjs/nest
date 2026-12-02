import { Controller, Get, UseFilters } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';

// 只用于验证绑定元数据，不执行 catch
class FirstFilter {
  catch(_exception: unknown, _host: ArgumentsHost) {}
}

class SecondFilter {
  catch(_exception: unknown, _host: ArgumentsHost) {}
}

@Controller('cats')
@UseFilters(FirstFilter)
class CatsController {
  @Get()
  @UseFilters(FirstFilter, SecondFilter)
  findAll(): void {}
}

describe('Binding filters：@UseFilters 元数据', () => {
  it('方法级与 Controller 级分别写入过滤器元数据', () => {
    expect(Reflect.getMetadata('__exceptionFilters__', CatsController.prototype.findAll)).toEqual([
      FirstFilter,
      SecondFilter,
    ]);
    expect(Reflect.getMetadata('__exceptionFilters__', CatsController)).toEqual([FirstFilter]);
  });
});
