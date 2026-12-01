import type { ArgumentsHost, ContextType, HttpArgumentsHost } from '../../common/index.js';

/** 保存 handler 参数，按 HTTP 上下文顺序提供 request / response。 */
export class ExecutionContextHost implements ArgumentsHost {
  private contextType: ContextType = 'http';

  constructor(private readonly args: any[]) {}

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

  getType<TContext extends string = ContextType>(): TContext {
    return this.contextType as TContext;
  }
}
