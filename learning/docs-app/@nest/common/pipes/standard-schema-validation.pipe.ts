import { BadRequestException } from '../exceptions/bad-request.exception.js';
interface StandardSchemaIssue {
  message: string;
}

type StandardSchemaResult =
  { value: unknown; issues?: never } | { issues: readonly StandardSchemaIssue[]; value?: never };

interface StandardSchema {
  '~standard': {
    validate(value: unknown): StandardSchemaResult | Promise<StandardSchemaResult>;
  };
}

interface PipeMetadata {
  schema?: unknown;
}

// 先检查 schema 结构，避免把不符合约定的对象当成 Standard Schema 调用。
function isStandardSchema(schema: unknown): schema is StandardSchema {
  if (typeof schema !== 'object' || schema === null || !('~standard' in schema)) {
    return false;
  }

  const standard = schema['~standard'];

  return (
    typeof standard === 'object' &&
    standard !== null &&
    'validate' in standard &&
    typeof standard.validate === 'function'
  );
}

export class StandardSchemaValidationPipe {
  async transform(value: unknown, metadata: PipeMetadata): Promise<unknown> {
    const schema = metadata.schema;

    // 没有 schema 时保持原值；装饰器允许只使用普通管道。
    if (schema === undefined) {
      return value;
    }

    if (!isStandardSchema(schema)) {
      throw new Error('参数 schema 不符合 Standard Schema 规范');
    }

    const result = await schema['~standard'].validate(value);

    // 与官方一致：校验失败抛 BadRequestException，由异常层返回 400。
    if (result.issues !== undefined) {
      const messages = result.issues.map((issue) => issue.message);
      throw new BadRequestException(messages);
    }

    // schema 可以转换输入，控制器应收到它返回的 value。
    return result.value;
  }
}
