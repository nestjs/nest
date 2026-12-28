import type { LoggerService } from '@nestjs/common';

export const CLIENT_NOT_INITIALIZED_ERROR =
  'Not initialized. Please call the "connect" method first.';

export const SERVER_NOT_INITIALIZED_ERROR =
  'Not initialized. Please call the "listen"/"startAllMicroservices" method before accessing the server.';

// A value that is not a number (such as NaN from an unset environment
// variable) gets the default: no size compares greater than NaN
export const parseMaxLimit = (
  value: number | undefined,
  defaultValue: number,
): number => (value == null || isNaN(value) ? defaultValue : value);

export function assertInitialized<T>(
  instance: T | null | undefined,
  errorMessage: string,
): T {
  if (!instance) {
    throw new Error(errorMessage);
  }
  return instance;
}

export function failPendingRequests(
  routingMap: Map<string, Function>,
  logger: LoggerService,
): void {
  if (routingMap.size === 0) {
    return;
  }
  const err = new Error('Connection closed');
  const callbacks = [...routingMap.values()];
  routingMap.clear();
  for (const callback of callbacks) {
    try {
      callback({ err });
    } catch (callbackErr) {
      // A failing callback must not keep the remaining requests pending
      // nor prevent the connection from being closed.
      logger.error(callbackErr);
    }
  }
}

// `quit()` rejects when the command cannot be sent (e.g., while reconnecting
// with the offline queue disabled), which would leave the other client open.
// Close the connection right away instead.
export async function quitRedisClient(client: {
  quit(): Promise<unknown>;
  disconnect(): void;
}): Promise<void> {
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}

export async function closeRmqChannelAndConnection(
  channel: { close(): Promise<unknown> } | null | undefined,
  connection: { close(): Promise<unknown> } | null | undefined,
  logger: LoggerService,
): Promise<void> {
  // The channel goes first, as amqplib settles its close on the broker's
  // reply, which never arrives once the connection is closed. The connection
  // is still closed when the channel close fails.
  const results = [
    ...(await Promise.allSettled([channel?.close()])),
    ...(await Promise.allSettled([connection?.close()])),
  ];
  const [failure, ...otherFailures] = results.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  otherFailures.forEach(({ reason }) => logger.error(reason));
  if (failure) {
    throw failure.reason;
  }
}
