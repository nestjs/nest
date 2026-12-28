import type { LoggerService } from '@nestjs/common';
import { isObject } from '@nestjs/common/internal';
import type { EventEmitter } from 'events';
import type { Subject } from 'rxjs';
import { NatsEventsMap, NatsStatus } from '../events/nats.events.js';

export async function handleNatsStatusUpdates<S extends string = NatsStatus>({
  client,
  logger,
  status$,
  statusEventEmitter,
  debug,
  shouldContinue,
  onDisconnect,
  onReconnect,
  onComplete,
}: {
  client: Record<string, any>;
  logger: LoggerService;
  status$: Subject<S>;
  statusEventEmitter: EventEmitter<any>;
  debug?: boolean;
  shouldContinue?: () => boolean;
  onDisconnect?: () => void;
  onReconnect?: () => void;
  onComplete?: () => void;
}): Promise<void> {
  for await (const status of client.status()) {
    if (shouldContinue && !shouldContinue()) {
      return;
    }
    try {
      switch (status.type) {
        case 'error':
          logger.error(
            `NatsError: type: "${status.type}", error: "${status.error}".`,
          );
          break;
        case 'disconnect':
          onDisconnect?.();
          logger.error(`NatsError: type: "${status.type}".`);
          status$.next(NatsStatus.DISCONNECTED as S);
          statusEventEmitter.emit(NatsEventsMap.DISCONNECT, status.server);
          break;
        case 'reconnecting':
          status$.next(NatsStatus.RECONNECTING as S);
          break;
        case 'reconnect':
          onReconnect?.();
          logger.log(`NatsStatus: type: "${status.type}".`);
          status$.next(NatsStatus.CONNECTED as S);
          statusEventEmitter.emit(NatsEventsMap.RECONNECT, status.server);
          break;
        case 'ping':
          if (debug) {
            logger.debug?.(
              `NatsStatus: type: "${status.type}", pending pings: "${status.pendingPings}".`,
            );
          }
          break;
        case 'update':
          logger.log(
            `NatsStatus: type: "${status.type}", added: "${status.added}", deleted: "${status.deleted}".`,
          );
          statusEventEmitter.emit(NatsEventsMap.UPDATE, {
            added: status.added,
            deleted: status.deleted,
          });
          break;
        default: {
          const data =
            'data' in status && isObject(status.data)
              ? JSON.stringify(status.data)
              : 'data' in status
                ? status.data
                : '';
          logger.log(`NatsStatus: type: "${status.type}", data: "${data}".`);
        }
      }
    } catch (err) {
      // A throwing listener must neither end the status updates nor
      // escape as an unhandled rejection
      logger.error(err);
    }
  }
  onComplete?.();
}
