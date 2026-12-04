import type { ExceptionFilterAdapter } from '../exceptions/base-exception-filter.js';

/**
 * 框架级 Provider：保存当前 HTTP 适配器，供应用创建后通过 app.get(HttpAdapterHost) 取用。
 * 官方还包含 listen$ / init$ 等事件流，学习版按当前用例只保留适配器的读写。
 */
export class HttpAdapterHost {
  private _httpAdapter?: ExceptionFilterAdapter;

  get httpAdapter(): ExceptionFilterAdapter {
    return this._httpAdapter as ExceptionFilterAdapter;
  }

  set httpAdapter(httpAdapter: ExceptionFilterAdapter) {
    this._httpAdapter = httpAdapter;
  }
}
