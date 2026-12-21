import { isObservable, lastValueFrom } from 'rxjs';
import { InvalidExceptionFilterException } from '../errors/exceptions/invalid-exception-filter.exception.js';
import { isThenable } from '../helpers/is-thenable.js';
import { ExternalExceptionFilter } from './external-exception-filter.js';
import {
  type ExceptionFilterMetadata,
  selectExceptionFilterMetadata,
  isEmptyArray,
  isUndefined,
} from '@nestjs/common/internal';
import type { ArgumentsHost } from '@nestjs/common';

export class ExternalExceptionsHandler extends ExternalExceptionFilter {
  private filters: ExceptionFilterMetadata[] = [];

  public next(exception: Error, host: ArgumentsHost): Promise<any> {
    const result = this.invokeCustomFilters(exception, host);
    if (isThenable(result) || isObservable(result)) {
      return this.transformToResult(result);
    }
    // `undefined` stands for "not handled": no filter caught the exception,
    // or the one that did returned nothing
    if (!isUndefined(result)) {
      return result;
    }
    return super.catch(exception, host);
  }

  public setCustomFilters(filters: ExceptionFilterMetadata[]) {
    if (!Array.isArray(filters)) {
      throw new InvalidExceptionFilterException();
    }
    this.filters = filters;
  }

  public invokeCustomFilters<T = any>(
    exception: T,
    host: ArgumentsHost,
  ): Promise<any> | undefined {
    if (isEmptyArray(this.filters)) {
      return;
    }

    const filter = selectExceptionFilterMetadata(this.filters, exception);
    return filter ? filter.func(exception, host) : undefined;
  }

  /**
   * A filter may answer with a stream, or with a promise of one, just as a
   * handler may. Filters made for another kind of context do so routinely:
   * an RPC exception filter that also covers external contexts (a global
   * filter of a hybrid application, for instance) reports the failure by
   * returning a stream that errors. Handing that stream out unsubscribed
   * would make it the value of a call that failed. Settling it here, as the
   * result of a handler is, lets the stream decide: its last value is the
   * result, its error fails the call.
   */
  private async transformToResult(resultOrDeferred: unknown): Promise<any> {
    const result = await resultOrDeferred;
    return isObservable(result) ? lastValueFrom(result) : result;
  }
}
