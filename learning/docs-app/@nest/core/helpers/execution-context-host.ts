import type { ContextType, ExecutionContext, HttpArgumentsHost } from '../../common/index.js';

/** 保存 handler 参数，按 HTTP 上下文顺序提供 request / response。 */
export class ExecutionContextHost implements ExecutionContext {
  private contextType: ContextType = 'http';

  constructor(
    private readonly args: any[],
    private readonly contextClass: Function = Object,
    private readonly handler: Function = () => undefined,
  ) {}

  getArgs<T extends Array<any> = any[]>(): T {
    return this.args as T;
  }

  getArgByIndex<T = any>(index: number): T {
    return this.args[index] as T;
  }

  switchToHttp(): HttpArgumentsHost {
    return {
      getRequest: () => this.getArgByIndex(0),
      getResponse: () => this.getArgByIndex(1),
    };
  }

  getClass<T = any>(): T {
    return this.contextClass as unknown as T;
  }

  getHandler(): Function {
    return this.handler;
  }

  getType<TContext extends string = ContextType>(): TContext {
    return this.contextType as TContext;
  }
}
