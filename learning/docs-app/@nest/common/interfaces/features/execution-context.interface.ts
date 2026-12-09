import type { ArgumentsHost } from './arguments-host.interface.js';

/** 执行上下文：在 ArgumentsHost 之上补充当前处理器与 Controller 信息。 */
export interface ExecutionContext extends ArgumentsHost {
  getClass<T = any>(): T;
  getHandler(): Function;
}
