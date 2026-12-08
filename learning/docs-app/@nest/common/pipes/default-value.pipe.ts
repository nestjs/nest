// 官方 DefaultValuePipe 的最小实现：只把 null / undefined 替换为默认值。
export class DefaultValuePipe<T = unknown> {
  constructor(private readonly defaultValue: T) {}

  transform(value: unknown): unknown {
    if (value === undefined || value === null) {
      return this.defaultValue;
    }

    return value;
  }
}
