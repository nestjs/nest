/**
 * A dependency of the host of a signal, as recorded by `insertRef`.
 */
interface SettlementSignalRef {
  id: string;
  settlementSignal?: SettlementSignal;
  /**
   * The signals of the loads that wait on the dependency.
   */
  dependents?: SettlementSignal[];
}

/**
 * Number of the latest `isCycle` check, which marks the signals it visits.
 */
let latestCheck = 0;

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
  private visitedAsDependency = 0;
  private visitedAsDependent = 0;

  /**
   * @param dependents Signals of the loads that wait on the host of this
   * signal, which `insertRef` adds to.
   */
  constructor(private readonly dependents: SettlementSignal[] = []) {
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
      ref.dependents?.push(this);
    }
  }

  /**
   * Check if relationship is circular, i.e. whether the host of this signal
   * is still waiting, directly or through other pending dependencies, on the
   * given wrapper.
   *
   * With the signal of the wrapper's own load, the loads that wait on it are
   * followed as well, one for each dependency visited, and the check ends as
   * soon as either side runs out. It runs for each consumer of a pending
   * provider, which may have hundreds of pending dependencies below it.
   * @param wrapperId Wrapper id to check.
   * @param wrapperSignal Signal of the load of the wrapper, if known.
   * @returns True if relationship is circular, false otherwise.
   */
  public isCycle(wrapperId: string, wrapperSignal?: SettlementSignal) {
    return this.search(
      wrapperId,
      wrapperSignal,
      wrapperSignal && [wrapperSignal],
    );
  }

  /**
   * Check whether the host of this signal is still waiting on the given wrapper
   * or load, like `isCycle`, for a load that is not the only one of the wrapper.
   * A transient provider asks for its own transient dependencies on behalf of
   * its inquirer, whose id is then the given one.
   * @param wrapperId Wrapper id to check.
   * @param loadSignal Signal of the load that asks, if known.
   * @returns True if the host waits on either of them, false otherwise.
   */
  public waitsOn(wrapperId: string, loadSignal?: SettlementSignal) {
    return this === loadSignal || this.search(wrapperId, loadSignal);
  }

  /**
   * A settled signal is no longer part of any cycle, while its refs can reach
   * the instances of a single request and the wrapper keeps its latest signal
   * for the lifetime of the application.
   */
  private markSettled() {
    this.completed = true;
    this.dependents.length = 0;
    this._refs.clear();
  }
  private search(
    wrapperId: string,
    signal: SettlementSignal | undefined,
    dependents?: SettlementSignal[],
  ): boolean {
    const check = ++latestCheck;
    const dependencies: SettlementSignal[] = [this];

    for (let i = 0; i < dependencies.length; i++) {
      if (dependents) {
        if (i === dependents.length) {
          return false;
        }
        for (const item of dependents[i].dependents) {
          if (item === this) {
            return true;
          }
          if (!item.completed && item.visitedAsDependent !== check) {
            item.visitedAsDependent = check;
            dependents.push(item);
          }
        }
      }
      for (const { id, settlementSignal } of dependencies[i]._refs.values()) {
        if (id === wrapperId) {
          return true;
        }
        if (!settlementSignal) {
          continue;
        }
        if (settlementSignal === signal) {
          return true;
        }
        if (
          !settlementSignal.completed &&
          settlementSignal.visitedAsDependency !== check
        ) {
          settlementSignal.visitedAsDependency = check;
          dependencies.push(settlementSignal);
        }
      }
    }
    return false;
  }
}
