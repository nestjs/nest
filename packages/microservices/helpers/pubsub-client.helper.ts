import type { LoggerService } from '@nestjs/common';
import { MaxPacketLengthExceededException } from '../errors/max-packet-length-exceeded.exception.js';
import type { ProducerDeserializer } from '../interfaces/deserializer.interface.js';
import type { IncomingResponse, WritePacket } from '../interfaces/index.js';

export function dispatchIncomingResponse(
  callback: ((packet: WritePacket) => any) | undefined,
  { err, response, isDisposed }: IncomingResponse,
) {
  if (isDisposed || err) {
    return callback?.({ err, response, isDisposed: true });
  }
  callback?.({ err, response });
}

export async function deserializeIncomingResponse(
  deserializer: ProducerDeserializer,
  packet: unknown,
  logger: LoggerService,
): Promise<IncomingResponse | undefined> {
  try {
    const response = await deserializer.deserialize(packet);
    if (!response) {
      throw new Error('deserializer returned nothing');
    }
    return response;
  } catch (error) {
    // Only the deserializer knows the id, so no request can be failed here.
    // Nobody awaits this listener, so a rejection would crash the process.
    logger.error(
      `Dropped a response that the deserializer failed on: ${error}`,
      (error as Error)?.stack,
    );
    return undefined;
  }
}

export function createPubSubResponseHandler<TBuffer extends string | Buffer>({
  maxMessageSize,
  getDeserializer,
  routingMap,
  logger,
  transportName,
  stringifyBuffer = false,
  onMissingCallback,
}: {
  maxMessageSize: number;
  getDeserializer: () => ProducerDeserializer;
  routingMap: Map<string, Function>;
  logger: LoggerService;
  transportName: string;
  stringifyBuffer?: boolean;
  onMissingCallback?: (id: unknown, buffer: TBuffer) => void;
}): (channel: string, buffer: TBuffer) => Promise<void> {
  return async (_channel: string, buffer: TBuffer) => {
    if (buffer.length > maxMessageSize) {
      // Decoding it could exhaust the heap, which ends the process. The id
      // is inside the reply, so the request fails when it times out.
      logger.error(
        `Dropped a response: ${new MaxPacketLengthExceededException(buffer.length).message}`,
      );
      return;
    }
    const raw = stringifyBuffer ? buffer.toString() : buffer;
    let packet: unknown;
    try {
      packet = JSON.parse(raw as string);
    } catch {
      logger.debug?.(
        `${transportName} response packet is not in json format, bypassing...`,
      );
      packet = raw;
    }
    const incomingResponse = await deserializeIncomingResponse(
      getDeserializer(),
      packet,
      logger,
    );
    if (!incomingResponse) {
      return;
    }
    const callback = routingMap.get(incomingResponse.id);
    if (!callback) {
      onMissingCallback?.(incomingResponse.id, buffer);
      return;
    }
    return dispatchIncomingResponse(
      callback as (packet: WritePacket) => any,
      incomingResponse,
    );
  };
}

export function publishPubSubPacket({
  packetId,
  responseChannel,
  routingMap,
  subscriptionsCount,
  callback,
  setCount,
  unsubscribe,
  subscribe,
  send,
  unsubscribeOnSubscribeError = false,
}: {
  packetId: string;
  responseChannel: string;
  routingMap: Map<string, Function>;
  subscriptionsCount: Map<string, number>;
  callback: (packet: WritePacket) => any;
  setCount: (channel: string, count: number) => void;
  unsubscribe: (channel: string) => void;
  subscribe?: (onSubscribed: (err?: any) => void) => void;
  send: (onDone: (err?: any) => void) => void;
  unsubscribeOnSubscribeError?: boolean;
}): () => void {
  // Counted right away rather than once published: a request that waits
  // for the broker to acknowledge the subscription depends on it as well,
  // so a concurrent request that finishes first must not unsubscribe.
  subscriptionsCount.set(
    responseChannel,
    (subscriptionsCount.get(responseChannel) || 0) + 1,
  );
  let isCounted = true;

  const teardown = (shouldUnsubscribe: boolean) => {
    if (!isCounted) {
      return;
    }
    isCounted = false;
    if (shouldUnsubscribe) {
      unsubscribe(responseChannel);
    } else {
      setCount(
        responseChannel,
        (subscriptionsCount.get(responseChannel) || 1) - 1,
      );
    }
    routingMap.delete(packetId);
  };

  const cleanup = () => teardown(true);
  const publishPacket = () => {
    if (!isCounted) {
      return;
    }
    try {
      send(err => {
        if (err && isCounted) {
          cleanup();
          callback({ err });
        }
      });
    } catch (err) {
      cleanup();
      callback({ err });
    }
  };

  try {
    // Registered before the subscription is acknowledged, so that
    // `handleClose()` fails a request that still waits for it as well
    routingMap.set(packetId, callback);
    if (!subscribe) {
      publishPacket();
      return cleanup;
    }
    subscribe(err => {
      if (!isCounted) {
        return;
      }
      if (err) {
        teardown(unsubscribeOnSubscribeError);
        return callback({ err });
      }
      publishPacket();
    });
    return cleanup;
  } catch (err) {
    teardown(false);
    callback({ err });
    return () => {};
  }
}
