import type { ExceptionFilterAdapter } from '../exceptions/base-exception-filter.js';

// 过滤器可用的平台无关适配器能力：写响应 + 读取请求 URL。
export interface HttpAdapterLike extends ExceptionFilterAdapter {
  getRequestUrl(request: unknown): string;
}

/**
 * 框架级 Provider：保存当前 HTTP 适配器，供应用创建后通过 app.get(HttpAdapterHost) 取用。
 * 官方还包含 listen$ / init$ 等事件流，学习版按当前用例只保留适配器的读写。
 */
export class HttpAdapterHost {
  private _httpAdapter?: HttpAdapterLike;

  get httpAdapter(): HttpAdapterLike {
    return this._httpAdapter as HttpAdapterLike;
  }

  set httpAdapter(httpAdapter: HttpAdapterLike) {
    this._httpAdapter = httpAdapter;
  }
}
