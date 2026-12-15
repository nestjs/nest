import type { CanActivate } from '@nestjs/common';
import { isObservable, lastValueFrom, Observable } from 'rxjs';
import { getClassRef } from '../helpers/class-ref-registry.js';
import { ExecutionContextHost } from '../helpers/execution-context-host.js';
import type { ContextType, Type } from '@nestjs/common';
import { type Controller, isEmptyArray } from '@nestjs/common/internal';

export class GuardsConsumer {
  public async tryActivate<TContext extends string = ContextType>(
    guards: CanActivate[],
    args: unknown[],
    instance: Controller,
    callback: (...args: unknown[]) => unknown,
    type?: TContext,
  ): Promise<boolean> {
    if (!guards || isEmptyArray(guards)) {
      return true;
    }
    const context = this.createContext(args, instance, callback);
    context.setType<TContext>(type!);

    for (const guard of guards) {
      const result = guard.canActivate(context);
      if (typeof result === 'boolean') {
        if (!result) {
          return false;
        }
        continue;
      }
      if (await this.pickResult(result)) {
        continue;
      }
      return false;
    }
    return true;
  }

  public createContext(
    args: unknown[],
    instance: Controller,
    callback: (...args: unknown[]) => unknown,
  ): ExecutionContextHost {
    return new ExecutionContextHost(
      args,
      getClassRef(instance) as Type<unknown>,
      callback,
    );
  }

  public async pickResult(
    result: boolean | Promise<boolean> | Observable<boolean>,
  ): Promise<boolean> {
    // "isObservable()" also recognises Observables created by another copy
    // of rxjs, which are not instances of the "Observable" class imported here
    const value = await result;
    if (isObservable(value)) {
      // An Observable that completes without emitting denies access, instead
      // of rejecting with an "EmptyError"
      return lastValueFrom(value, { defaultValue: false });
    }
    return value;
  }
}
