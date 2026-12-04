import { STATUS_CODES } from 'node:http';
import {
  HttpException,
  HttpStatus,
  IntrinsicException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '../../common/index.js';
import type { HttpAdapterHost } from '../helpers/http-adapter-host.js';

// 过滤器处理异常所需的最小适配器能力：统一写响应。
export interface ExceptionFilterAdapter {
  reply(response: unknown, body: unknown, statusCode?: number): unknown;
}

/**
 * 默认异常处理基类：
 * - HttpException 按其响应体规则返回；
 * - 其他异常记录日志（IntrinsicException 除外）并返回默认 500。
 */
export class BaseExceptionFilter implements ExceptionFilter<unknown> {
  private readonly logger = new Logger('ExceptionsHandler');
  private httpAdapterHost?: HttpAdapterHost;

  constructor(protected readonly applicationRef?: ExceptionFilterAdapter) {}

  // APP_FILTER 由 DI 创建，构造时拿不到适配器；由框架在适配器就绪后补上。
  setHttpAdapterHost(httpAdapterHost: HttpAdapterHost): void {
    this.httpAdapterHost = httpAdapterHost;
  }

  catch(exception: unknown, host: ArgumentsHost): unknown {
    const applicationRef = this.applicationRef ?? this.httpAdapterHost?.httpAdapter;

    if (!applicationRef) {
      throw new Error('BaseExceptionFilter 缺少 HttpAdapter：请通过构造器传入，或由框架注入 HttpAdapterHost');
    }

    const response = host.getArgByIndex(1);

    if (!(exception instanceof HttpException)) {
      // 内置异常属于正常流程，不写错误日志
      if (!(exception instanceof IntrinsicException)) {
        this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
      }

      return applicationRef.reply(
        response,
        { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Internal server error' },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();

    const responseBody =
      typeof exceptionResponse === 'string'
        ? {
            statusCode: status,
            message: exceptionResponse,
            // errorCode 属于响应体，客户端可消费；cause 仍留在实例上不返回
            ...(exception.errorCode !== undefined ? { errorCode: exception.errorCode } : {}),
          }
        : exceptionResponse instanceof Error
          ? {
              statusCode: status,
              message: STATUS_CODES[status] ?? 'HTTP Error',
            }
          : exceptionResponse;

    return applicationRef.reply(response, responseBody, status);
  }
}
