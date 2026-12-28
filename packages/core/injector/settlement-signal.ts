/**
 * A dependency of the host of a signal, as recorded by `insertRef`.
 */
interface SettlementSignalRef {
  id: string;
  settlementSignal?: SettlementSignal;
}

/**
 * SettlementSignal is used to signal the resolution of a provider/instance.
 * Calling `complete` or `error` will resolve the promise returned by `asPromise`.
 * Can be used to detect circular dependencies.
 */
export class SettlementSignal {
  private readonly _refs = new Map<string, SettlementSignalRef>();
  private readonly settledPromise: Promise<unknown>;
  private settleFn!: (err?: unknown) => void;
  private completed = false;

  constructor() {
    this.settledPromise = new Promise<unknown>(resolve => {
      this.settleFn = resolve;
    });
  }

  /**
   * Resolves the promise returned by `asPromise`.
   */
  public complete() {
    this.markSettled();
    this.settleFn();
  }

  /**
   * Rejects the promise returned by `asPromise` with the given error.
   * @param err Error to reject the promise returned by `asPromise` with.
   */
  public error(err: unknown) {
    this.markSettled();
    this.settleFn(err);
  }

  /**
   * Returns a promise that will be resolved when `complete` or `error` is called.
   * @returns Promise that will be resolved when `complete` or `error` is called.
   */
  public asPromise() {
    return this.settledPromise;
  }

  /**
   * Inserts a wrapper that the host of this signal depends on.
   * @param ref Wrapper to insert.
   */
  public insertRef(ref: SettlementSignalRef) {
    if (!this.completed) {
      this._refs.set(ref.id, ref);
    }
  }

  /**
   * Check if relationship is circular, i.e. whether the host of this signal
   * is still waiting, directly or through other pending dependencies, on the
   * given wrapper.
   * @param wrapperId Wrapper id to check.
   * @param wrapperSignal Signal of the load that asks, if known. A transient
   * provider asks for its own transient dependencies on behalf of its inquirer,
   * whose id is then the given one.
   * @returns True if relationship is circular, false otherwise.
   */
  public isCycle(wrapperId: string, wrapperSignal?: SettlementSignal) {
    return this.waitsOn(wrapperId, wrapperSignal, new Set());
  }

  /**
   * A settled signal is no longer part of any cycle, while its refs can reach
   * the instances of a single request and the wrapper keeps its latest signal
   * for the lifetime of the application.
   */
  private markSettled() {
    this.completed = true;
    this._refs.clear();
  }

  private waitsOn(
    wrapperId: string,
    wrapperSignal: SettlementSignal | undefined,
    visited: Set<SettlementSignal>,
  ): boolean {
    if (this === wrapperSignal) {
      return true;
    }
    if (this.completed || visited.has(this)) {
      return false;
    }
    visited.add(this);

    for (const [refId, ref] of this._refs) {
      if (
        refId === wrapperId ||
        ref.settlementSignal?.waitsOn(wrapperId, wrapperSignal, visited)
      ) {
        return true;
      }
    }
    return false;
  }
}
