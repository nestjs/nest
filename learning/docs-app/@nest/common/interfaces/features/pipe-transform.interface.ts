// 参数在管道中的来源类型。
export type ArgumentMetadataType = 'body' | 'query' | 'param' | 'custom';

// 传给 PipeTransform.transform 的参数元数据（官方字段的最小实现）。
export interface ArgumentMetadata {
  type: ArgumentMetadataType;
  metatype?: Function;
  data?: string;
  schema?: unknown;
}

// 所有管道都必须实现的契约：T 为输入，R 为转换结果。
export interface PipeTransform<T = unknown, R = unknown> {
  transform(value: T, metadata: ArgumentMetadata): R;
}
