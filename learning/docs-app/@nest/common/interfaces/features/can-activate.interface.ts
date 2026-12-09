import type { Observable } from 'rxjs';
import type { ExecutionContext } from './execution-context.interface.js';

/** 所有 Guard 都必须实现的契约：返回是否允许当前请求继续。 */
export interface CanActivate {
  canActivate(context: ExecutionContext): boolean | Promise<boolean> | Observable<boolean>;
}
