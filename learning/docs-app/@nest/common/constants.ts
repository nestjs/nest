export const PATH_METADATA = 'path';
export const CONTROLLER_WATERMARK = '__controller__';
export const METHOD_METADATA = 'method';
export const INJECTABLE_WATERMARK = '__injectable__';
export const OPTIONAL_DEPS_METADATA = 'optional:paramtypes';
export const PROPERTY_DEPS_METADATA = 'self:properties_metadata';
export const PARAM_DECORATORS_METADATA = '__param_decorators__';
export const HTTP_CODE_METADATA = '__httpCode__';
export const HOST_METADATA = 'host';
export const HEADERS_METADATA = '__headers__';
// 路由执行阶段会读取这个重定向配置。
export const REDIRECT_METADATA = '__redirect__';
export const GLOBAL_MODULE_METADATA = '__module:global__';
export const SELF_DECLARED_DEPS_METADATA = 'self:paramtypes';
// 标记类是异常过滤器，并记录它要捕获的异常类型。
export const CATCH_WATERMARK = '__catch__';
export const FILTER_CATCH_EXCEPTIONS = '__filterCatchExceptions__';
// 方法或 Controller 上通过 @UseFilters() 绑定的过滤器。
export const EXCEPTION_FILTERS_METADATA = '__exceptionFilters__';
// 方法或 Controller 上通过 @UsePipes() 绑定的管道。
export const PIPES_METADATA = '__pipes__';
// 方法或 Controller 上通过 @UseGuards() 绑定的 Guard。
export const GUARDS_METADATA = '__guards__';
