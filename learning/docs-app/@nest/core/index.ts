// main.ts 从 '@nestjs/core' 导入 NestFactory 时，会通过这个公共入口找到手写实现。
export { NestFactory } from './nest-factory.js';

// NestFactory.create() 返回的应用对象需要提供 main.ts 调用的 listen() 方法。
export { NestApplication } from './nest-application.js';
// Arguments host 的运行时实现，供过滤器取得 request / response。
export { ExecutionContextHost } from './helpers/execution-context-host.js';
export { APP_FILTER, APP_GUARD, APP_PIPE } from './constants.js';
// 默认异常处理基类，供自定义过滤器继承并委托父类逻辑。
export { BaseExceptionFilter } from './exceptions/base-exception-filter.js';
// 框架级 Provider：保存当前 HTTP 适配器，供 app.get() 取用。
export { HttpAdapterHost } from './helpers/http-adapter-host.js';
export { Reflector } from './services/reflector.service.js';
