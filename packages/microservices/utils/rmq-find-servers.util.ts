import { isUndefined } from '@nestjs/common/internal';
import type { AmqpConnectionManagerSocketOptions } from '../external/rmq-url.interface.js';

/**
 * amqp-connection-manager calls `findServers` with a callback and only reads
 * a returned Promise, so it never connects through a `findServers` that
 * returns the servers directly. This wraps such a result in a Promise, and
 * keeps passing the callback on.
 */
export function toAmqpFindServers(
  findServers: AmqpConnectionManagerSocketOptions['findServers'],
) {
  return (
    findServers &&
    ((callback: (urls: string | string[]) => void) => {
      const urls = (findServers as (callback: unknown) => unknown)(callback);
      return isUndefined(urls) ? urls : Promise.resolve(urls);
    })
  );
}
