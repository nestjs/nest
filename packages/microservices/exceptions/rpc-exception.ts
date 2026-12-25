import { isObject, isString } from '@nestjs/common/internal';

/**
 * @publicApi
 */
export class RpcException extends Error {
  constructor(private readonly error: string | object) {
    super();
    this.initMessage();
  }

  public initMessage() {
    if (isString(this.error)) {
      this.message = this.error;
    } else if (
      isObject(this.error) &&
      isString((this.error as Record<string, any>).message)
    ) {
      this.message = (this.error as Record<string, any>).message;
    } else if (this.constructor) {
      // Words of the class name: an acronym ("HTTP"), a word ("Proxy", also
      // one that is not capitalized) or a number
      this.message =
        this.constructor.name
          .match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g)
          ?.join(' ') ?? 'Error';
    }
  }

  public getError(): string | object {
    return this.error;
  }
}
