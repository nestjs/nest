// 使用 Express 的应用类型描述底层 HTTP 服务，但核心应用只依赖它的 listen 能力。
import type { Server } from 'node:http';
import type { Application, RequestHandler } from 'express';
import { Logger, type CanActivate, type ExceptionFilter, PipeTransform } from '../common/index.js';
import { HttpAdapterHost } from './helpers/http-adapter-host.js';

export class NestApplication {
  private initialized = false;
  private readonly logger = new Logger(NestApplication.name);
  private server?: Server;

  constructor(
    private readonly httpServer: Application,
    private readonly registerRoutes: () => void,
    private readonly globalFilters: Array<ExceptionFilter | Function> = [],
    private readonly httpAdapterHost?: HttpAdapterHost,
    private readonly globalPipes: Array<PipeTransform | Function> = [],
    private readonly globalGuards: Array<CanActivate | Function> = [],
  ) {}

  useGlobalPipes(...pipes: Array<PipeTransform | Function>): void {
    this.globalPipes.push(...pipes);
  }

  useGlobalGuards(...guards: Array<CanActivate | Function>): this {
    this.globalGuards.push(...guards);
    return this;
  }

  // 全局过滤器在模块上下文之外注册，按实例保存，供路由异常处理使用。
  useGlobalFilters(...filters: Array<ExceptionFilter | Function>): this {
    this.globalFilters.push(...filters);
    return this;
  }

  getHttpServer(): Application {
    return this.httpServer;
  }

  // 学习版最小 app.get()：当前只支持取回框架级 Provider HttpAdapterHost。
  get<T>(token: new (...args: any[]) => T): T {
    if ((token as unknown) === HttpAdapterHost && this.httpAdapterHost) {
      return this.httpAdapterHost as unknown as T;
    }

    throw new Error('当前学习版 app.get() 只支持取回 HttpAdapterHost');
  }

  // 将 Express 应用级配置透传到底层 HTTP 服务，并支持链式调用。
  set(setting: string, value: unknown): this {
    this.httpServer.set(setting, value);
    return this;
  }

  async listen(port: string | number): Promise<void> {
    const numericPort = typeof port === 'number' ? port : Number(port);
    if (!Number.isInteger(numericPort) || numericPort < 0 || numericPort > 65535) {
      throw new RangeError(`无效的 HTTP 端口：${port}`);
    }

    // 启动前先注册路由，保证 app.use() 的中间件排在路由前面。
    await this.init();

    return new Promise((resolve, reject) => {
      const server = this.httpServer.listen(numericPort, () => resolve());

      // 记录监听错误，同时把原错误继续交给调用方。
      server.once('error', (error) => {
        this.logger.error(error.toString());
        reject(error);
      });

      this.server = server;
    });
  }

  // 关闭 listen() 启动的服务；没有启动过时直接返回。
  close(): Promise<void> {
    const server = this.server;
    if (!server) {
      return Promise.resolve();
    }

    this.server = undefined;
    return new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  // 与官方一致：use() 把中间件交给底层 HTTP 服务注册。
  use(...handlers: RequestHandler[]): this {
    this.httpServer.use(...handlers);
    return this;
  }

  // 只初始化一次：路由注册成功后输出就绪日志。
  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.registerRoutes();
    this.initialized = true;
    this.logger.log('Nest application successfully started');
  }
}
