import 'reflect-metadata';
import { PARAM_DECORATORS_METADATA } from '../../constants.js';
export interface ResDecoratorOptions {
  passthrough?: boolean;
}

// 参数级管道：管道类（由框架实例化）或已创建的实例。
export interface ParameterPipeLike {
  transform(value: unknown, metadata?: unknown): unknown;
}

export type ParameterPipe = Function | ParameterPipeLike;

function createParamDecorator(decoratorName: string, options?: any): ParameterDecorator {
  return (target: object, propertyKey: string | symbol | undefined, parameterIndex: number) => {
    if (propertyKey === undefined) {
      return;
    }

    const existingDecorators = Reflect.getOwnMetadata(PARAM_DECORATORS_METADATA, target, propertyKey) || {};

    existingDecorators[parameterIndex] = {
      decorator: decoratorName,
      options: options || {},
    };

    Reflect.defineMetadata(PARAM_DECORATORS_METADATA, existingDecorators, target, propertyKey);
  };
}

export function Res(options?: ResDecoratorOptions): ParameterDecorator {
  return createParamDecorator('Res', options);
}

export function Req(): ParameterDecorator {
  return createParamDecorator('Req');
}

export function Next(): ParameterDecorator {
  return createParamDecorator('Next');
}

export const Request = Req;
export const Response = Res;

export function Param(options?: ParameterDecoratorOptions): ParameterDecorator;
export function Param(name?: string, options?: ParameterDecoratorOptions): ParameterDecorator;
export function Param(name?: string, ...pipes: ParameterPipe[]): ParameterDecorator;
export function Param(...pipes: ParameterPipe[]): ParameterDecorator;
export function Param(
  nameOrOptions?: string | ParameterDecoratorOptions | ParameterPipe,
  ...rest: Array<ParameterDecoratorOptions | ParameterPipe | undefined>
): ParameterDecorator {
  return createParamDecorator('Param', normalizeParameterOptions(nameOrOptions, rest));
}

export function Query(options?: ParameterDecoratorOptions): ParameterDecorator;
export function Query(name?: string, options?: ParameterDecoratorOptions): ParameterDecorator;
export function Query(name?: string, ...pipes: ParameterPipe[]): ParameterDecorator;
export function Query(...pipes: ParameterPipe[]): ParameterDecorator;
export function Query(
  nameOrOptions?: string | ParameterDecoratorOptions | ParameterPipe,
  ...rest: Array<ParameterDecoratorOptions | ParameterPipe | undefined>
): ParameterDecorator {
  return createParamDecorator('Query', normalizeParameterOptions(nameOrOptions, rest));
}

export function Headers(name?: string): ParameterDecorator {
  return createParamDecorator('Headers', { name });
}

export function Ip(): ParameterDecorator {
  return createParamDecorator('Ip');
}

export function HostParam(name?: string): ParameterDecorator {
  return createParamDecorator('HostParam', { name });
}

// @Session() 从当前请求对象中提取 session。
export function Session(): ParameterDecorator {
  return createParamDecorator('Session');
}

// @Cookies() 从请求对象中提取 cookie-parser 解析出的 Cookie；传 name 时只取该项。
export function Cookies(name?: string): ParameterDecorator {
  return createParamDecorator('Cookies', { name });
}

// @SignedCookies() 提取签名验证通过的 Cookie；传 name 时只取该项。
export function SignedCookies(name?: string): ParameterDecorator {
  return createParamDecorator('SignedCookies', { name });
}

// @RawBody() 提取未经解析的原始请求体 Buffer；需要在创建应用时开启 rawBody。
export function RawBody(options?: ParameterDecoratorOptions): ParameterDecorator {
  return createParamDecorator('RawBody', options);
}

// 参数装饰器的 options：schema 与额外管道；官方两参数写法会归一化到这里。
export interface ParameterDecoratorOptions {
  schema?: unknown;
  pipes?: ParameterPipe[];
}

function isPipe(value: unknown): value is ParameterPipe {
  return (
    typeof value === 'function' ||
    (typeof value === 'object' && value !== null && typeof (value as { transform?: unknown }).transform === 'function')
  );
}

// 归一化后的内部结构：运行时还要携带参数名，因此不直接复用公开 options 类型。
interface NormalizedParameterOptions {
  name?: string;
  schema?: unknown;
  pipes?: ParameterPipe[];
}

// 同时兼容 @Param('id', { schema })、@Param('id', Pipe) 与 @Param(Pipe)。
function normalizeParameterOptions(
  nameOrOptions: string | ParameterDecoratorOptions | ParameterPipe | undefined,
  rest: Array<ParameterDecoratorOptions | ParameterPipe | undefined>,
): NormalizedParameterOptions {
  if (typeof nameOrOptions === 'string') {
    const [maybeOptions, ...pipeArgs] = rest;

    if (isPipe(maybeOptions)) {
      return { name: nameOrOptions, pipes: [maybeOptions, ...pipeArgs.filter(isPipe)] };
    }

    return {
      name: nameOrOptions,
      ...(isParameterDecoratorOptions(maybeOptions) ? maybeOptions : {}),
    };
  }

  if (isPipe(nameOrOptions)) {
    return { pipes: [nameOrOptions, ...rest.filter(isPipe)] };
  }

  if (isParameterDecoratorOptions(nameOrOptions)) {
    return { name: undefined, ...nameOrOptions };
  }

  return {};
}

// 区分 @Body('name') 与 @Body({ schema })：对象且不是字符串，就当作 options。
function isParameterDecoratorOptions(value: unknown): value is ParameterDecoratorOptions {
  return typeof value === 'object' && value !== null;
}

export function Body(options?: ParameterDecoratorOptions): ParameterDecorator;
export function Body(name?: string, options?: ParameterDecoratorOptions): ParameterDecorator;
export function Body(name?: string, ...pipes: ParameterPipe[]): ParameterDecorator;
export function Body(...pipes: ParameterPipe[]): ParameterDecorator;
export function Body(
  nameOrOptions?: string | ParameterDecoratorOptions | ParameterPipe,
  ...rest: Array<ParameterDecoratorOptions | ParameterPipe | undefined>
): ParameterDecorator {
  return createParamDecorator('Body', normalizeParameterOptions(nameOrOptions, rest));
}
