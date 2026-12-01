import { Catch, HttpException } from '@nestjs/common';

// 只声明捕获类型，不在本步执行过滤器
@Catch(HttpException)
class SingleTypeFilter {}

@Catch(HttpException, Error)
class MultiTypeFilter {}

describe('异常过滤器：@Catch 元数据', () => {
  it('单个类型写入捕获类型数组和过滤器标记', () => {
    expect(Reflect.getMetadata('__filterCatchExceptions__', SingleTypeFilter)).toEqual([HttpException]);
    expect(Reflect.getMetadata('__catch__', SingleTypeFilter)).toBe(true);
  });

  it('多个类型按声明顺序保存', () => {
    expect(Reflect.getMetadata('__filterCatchExceptions__', MultiTypeFilter)).toEqual([HttpException, Error]);
  });
});
