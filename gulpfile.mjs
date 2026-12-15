/**
 * Load the TypeScript gulpfile through tsx, which simply loads all the tasks.
 * The tasks are really inside tools/gulp/tasks.
 */

import { register } from 'tsx/esm/api';

register({ tsconfig: './tools/gulp/tsconfig.json' });

await import('./tools/gulp/gulpfile.ts');
