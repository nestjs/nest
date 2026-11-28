import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

const logCases = [
  { level: 'log', channel: 'log' },
  { level: 'warn', channel: 'warn' },
  { level: 'error', channel: 'error' },
] as const;

describe('日志器：Logger 输出通道与上下文前缀', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(logCases)('调用 $level 方法时会走对应的 console.$channel 通道并带上上下文前缀', ({ level, channel }) => {
    const output = vi.spyOn(console, channel).mockImplementation(() => undefined);
    const logger = new Logger('RouteConflictDetector');

    // 每个日志级别都应走对应输出通道，并带上来源上下文。
    logger[level]('duplicate route found');

    expect(output).toHaveBeenCalledWith('[RouteConflictDetector] duplicate route found');
  });
});
