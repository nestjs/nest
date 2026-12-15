/**
 * @publicApi
 */
export class PendingMessagesTimeoutException extends Error {
  constructor(bufferedLength: number, timeout: number) {
    super(
      `The remote peer has too many messages being handled: none of them settled in the last ${timeout}ms while further messages waited (${bufferedLength} character(s) waiting)`,
    );
  }
}
