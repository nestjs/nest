import { createRequire } from 'module';
import { fileURLToPath } from 'url';

/**
 * Loads a package synchronously, resolved from this package.
 */
export function requirePackage(packageName: string): any {
  return createRequire(import.meta.url)(packageName);
}

/**
 * Whether `require()` returns the same modules as `import`. It cannot load ES
 * modules before Node.js 20.19 and 22.12, and gives second copies of them when
 * a test runner evaluates the packages itself (e.g. Vitest with
 * `server.deps.inline`), so classes such as `StreamableFile` would not match.
 */
export function canRequireImportedModules(): boolean {
  try {
    const self = requirePackage(fileURLToPath(import.meta.url));
    return self.canRequireImportedModules === canRequireImportedModules;
  } catch {
    return false;
  }
}
