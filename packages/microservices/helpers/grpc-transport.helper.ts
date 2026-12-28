import type { LoggerService } from '@nestjs/common';
import { isObject } from '@nestjs/common/internal';
import { InvalidProtoDefinitionException } from '../errors/invalid-proto-definition.exception.js';
import type { ChannelOptions } from '../external/grpc-options.interface.js';
import type { GrpcOptions } from '../interfaces/index.js';
import { getGrpcPackageDefinition } from './grpc-helpers.js';

const GRPC_CHANNEL_OPTION_KEYS = [
  ['maxSendMessageLength', 'grpc.max_send_message_length'],
  ['maxReceiveMessageLength', 'grpc.max_receive_message_length'],
  ['maxMetadataSize', 'grpc.max_metadata_size'],
] as const;

const GRPC_KEEPALIVE_KEYS: Record<
  keyof NonNullable<GrpcOptions['options']['keepalive']>,
  string
> = {
  keepaliveTimeMs: 'grpc.keepalive_time_ms',
  keepaliveTimeoutMs: 'grpc.keepalive_timeout_ms',
  keepalivePermitWithoutCalls: 'grpc.keepalive_permit_without_calls',
  http2MaxPingsWithoutData: 'grpc.http2.max_pings_without_data',
  http2MinTimeBetweenPingsMs: 'grpc.http2.min_time_between_pings_ms',
  http2MinPingIntervalWithoutDataMs:
    'grpc.http2.min_ping_interval_without_data_ms',
  http2MaxPingStrikes: 'grpc.http2.max_ping_strikes',
};

export function buildGrpcChannelOptions(
  options: GrpcOptions['options'] | undefined,
): ChannelOptions {
  // A copy, so the limits below never reach an object the caller may share
  const channelOptions: ChannelOptions = { ...options?.channelOptions };
  if (!options) {
    return channelOptions;
  }
  for (const [optionKey, channelKey] of GRPC_CHANNEL_OPTION_KEYS) {
    if (options[optionKey]) {
      channelOptions[channelKey] = options[optionKey];
    }
  }
  return channelOptions;
}

export function getGrpcKeepaliveOptions(
  keepalive: GrpcOptions['options']['keepalive'] | undefined,
): Record<string, any> {
  if (!isObject(keepalive)) {
    return {};
  }
  const keepaliveOptions: Record<string, any> = {};
  for (const [optionKey, optionValue] of Object.entries(keepalive)) {
    const key = GRPC_KEEPALIVE_KEYS[optionKey];
    if (key !== undefined) {
      keepaliveOptions[key] = optionValue;
    }
  }
  return keepaliveOptions;
}

export function loadGrpcProto(
  options: GrpcOptions['options'],
  grpcProtoLoaderPackage: any,
  grpcPackage: any,
  logger: LoggerService,
  onPackageDefinition?: (packageDefinition: any) => void,
): any {
  try {
    const packageDefinition = getGrpcPackageDefinition(
      options,
      grpcProtoLoaderPackage,
    );
    onPackageDefinition?.(packageDefinition);
    return grpcPackage.loadPackageDefinition(packageDefinition);
  } catch (err) {
    const invalidProtoError = new InvalidProtoDefinitionException(err.path);
    const message = err?.message || invalidProtoError.message;
    logger.error(message, invalidProtoError.stack);
    throw invalidProtoError;
  }
}

export function lookupGrpcPackage(root: any, packageName: string): any {
  /** Reference: https://github.com/kondi/rxjs-grpc */
  let pkg = root;
  if (!packageName) {
    return pkg;
  }
  for (const name of packageName.split('.')) {
    if (!pkg) {
      break;
    }
    pkg = pkg[name];
  }
  return pkg;
}
