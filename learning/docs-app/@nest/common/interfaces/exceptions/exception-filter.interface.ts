import type { ArgumentsHost } from '../features/arguments-host.interface.js';

/** 异常过滤器：catch 接收当前异常与执行上下文。 */
export interface ExceptionFilter<T = any> {
  catch(exception: T, host: ArgumentsHost): any;
}
