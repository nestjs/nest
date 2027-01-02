import { Logger } from '@nestjs/common';
import { connectable, Observable, Subject, tap } from 'rxjs';
import { MsPattern } from '../interfaces/index.js';
import { transformPatternToRoute } from './transform-pattern.utils.js';

const logger = new Logger('ClientProxy');

/**
 * Sends an event right away, whether or not the returned observable is
 * subscribed to. An error that no subscriber receives is logged, as the event
 * would be lost without a trace otherwise.
 */
export function sendEvent<T>(
  pattern: MsPattern,
  source: Observable<T>,
): Observable<T> {
  const subject = new Subject<T>();
  const event$ = connectable(
    source.pipe(
      tap({
        error: err => {
          if (!subject.observed) {
            logFailedEvent(pattern, err);
          }
        },
      }),
    ),
    { connector: () => subject, resetOnDisconnect: false },
  );
  event$.connect();
  return event$;
}

function logFailedEvent(pattern: MsPattern, err: any) {
  // "amqp-connection-manager" rejects with "{ err, url }": the url can hold a password
  const error = err?.err ?? err;
  // An "AggregateError" of a failed connection has a code, but no message
  const reason = error?.message || error?.code || error;
  logger.error(
    `Failed to send the event "${transformPatternToRoute(pattern)}": ${reason}`,
    error?.stack,
  );
}
