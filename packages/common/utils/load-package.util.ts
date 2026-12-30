import { createRequire } from 'module';
import { Logger } from '../services/logger.service.js';

const MISSING_REQUIRED_DEPENDENCY = (name: string, reason: string) =>
  `The "${name}" package is missing. Please, make sure to install it to use ${reason}.`;

const FAILED_REQUIRED_DEPENDENCY = (name: string, reason: string) =>
  `The "${name}" package, required to use ${reason}, failed to load.`;

const logger = new Logger('PackageLoader');

/**
 * Cache of already-loaded packages keyed by package name.
 * Allows subsequent calls (including synchronous ones) to
 * return the module without another async import().
 */
const packageCache = new Map<string, any>();

/**
 * Whether the package itself is not installed. One that is installed can fail
 * to load too, e.g. when a dependency of its own is missing.
 */
export function isPackageMissing(packageName: string, error: any): boolean {
  return (
    ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error?.code) &&
    String(error.message).includes(`'${packageName}'`)
  );
}

function exitWithLoadError(
  packageName: string,
  context: string,
  error: any,
): never {
  if (isPackageMissing(packageName, error)) {
    logger.error(MISSING_REQUIRED_DEPENDENCY(packageName, context));
  } else {
    logger.error(
      FAILED_REQUIRED_DEPENDENCY(packageName, context),
      error?.stack ?? error,
    );
  }
  Logger.flush();
  process.exit(1);
}

export async function loadPackage(
  packageName: string,
  context: string,
  loaderFn?: Function,
) {
  const cached = packageCache.get(packageName);
  if (cached) {
    return cached;
  }
  try {
    const pkg = loaderFn ? await loaderFn() : await import(packageName);
    packageCache.set(packageName, pkg);
    return pkg;
  } catch (e) {
    exitWithLoadError(packageName, context, e);
  }
}

/**
 * Synchronously loads a package using `createRequire` and caches it.
 * This is meant for optional dependencies that must be loaded in
 * synchronous contexts (e.g. constructors).
 *
 * Prefer {@link loadPackage} with a literal `() => import('pkg')` loader, or a
 * static import for packages that are regular dependencies: not every bundler
 * can see a package loaded through `createRequire`. webpack 5 resolves
 * `createRequire(import.meta.url)('pkg')`, while esbuild and rolldown leave it
 * out of the bundle without a warning (evanw/esbuild#1828), so applications
 * bundled with those have to mark the package as external.
 *
 * @param loaderFn Optional synchronous loader (e.g.
 *   `() => createRequire(import.meta.url)('pkg')`), resolved from the calling
 *   package rather than from `@nestjs/common`.
 *   Falls back to a `createRequire` call resolved from this file.
 */
export function loadPackageSync(
  packageName: string,
  context: string,
  loaderFn?: () => any,
): any {
  const cached = packageCache.get(packageName);
  if (cached) {
    return cached;
  }
  try {
    const pkg = loaderFn
      ? loaderFn()
      : createRequire(import.meta.url)(packageName);
    packageCache.set(packageName, pkg);
    return pkg;
  } catch (e) {
    exitWithLoadError(packageName, context, e);
  }
}

/**
 * Synchronously returns a package that was previously loaded and cached
 * via {@link loadPackage}. Throws if the package has not been loaded yet.
 *
 * Use this in methods that must remain synchronous (e.g. `connectMicroservice`).
 * Ensure that `loadPackage()` has been `await`ed for the same package name
 * before calling this function (typically during `init()` or `compile()`).
 */
export function loadPackageCached(packageName: string, context?: string): any {
  const cached = packageCache.get(packageName);
  if (!cached) {
    if (context) {
      // The package was not preloaded (typically because it is not
      // installed). Fall back to a synchronous load so the user gets the
      // actionable "package is missing" message instead of an internal error.
      return loadPackageSync(packageName, context);
    }
    throw new Error(
      `Package "${packageName}" has not been loaded yet. ` +
        `Ensure loadPackage("${packageName}", ...) has been awaited before calling loadPackageCached.`,
    );
  }
  return cached;
}

/**
 * Attempts to load and cache a package. Returns the loaded module on success
 * or `null` if the package is not installed.
 *
 * Unlike {@link loadPackage}, this function does **not** terminate the process
 * when the package is missing, making it suitable for optional dependencies.
 */
export async function tryLoadPackage(
  packageName: string,
  loaderFn?: Function,
): Promise<any> {
  const cached = packageCache.get(packageName);
  if (cached) {
    return cached;
  }
  try {
    const pkg = loaderFn ? await loaderFn() : await import(packageName);
    packageCache.set(packageName, pkg);
    return pkg;
  } catch {
    return null;
  }
}
