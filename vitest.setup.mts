import { vi } from 'vitest';

// Runs before each spec file. With `isolate: false`, the files that share a
// worker would also share its modules, and with them state such as the static
// logger of `Logger` or the cache of `loadPackage()`, and `vi.mock()` would not
// reach a module that an earlier file has loaded.
vi.resetModules();
