export type ContextType = 'http' | 'ws' | 'rpc';

/** HTTP 执行上下文：取得当前请求 / 响应对象。 */
export interface HttpArgumentsHost {
  getRequest<T = any>(): T;
  getResponse<T = any>(): T;
}

/** 按执行上下文取参数的统一入口；当前只实现 HTTP，其余上下文留待后续主题。 */
export interface ArgumentsHost {
  getArgs<T extends Array<any> = any[]>(): T;
  getArgByIndex<T = any>(index: number): T;
  switchToHttp(): HttpArgumentsHost;
  getType<TContext extends string = ContextType>(): TContext;
}
