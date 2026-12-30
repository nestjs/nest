import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import * as ts from 'typescript';
import { pathToFileURL } from 'url';
import { canRequireImportedModules } from '../../utils/require-package.util.js';

describe('canRequireImportedModules', () => {
  it('should be false when the test runner evaluates the package itself', () => {
    expect(canRequireImportedModules()).toBe(false);
  });

  it('should be true when Node.js loads the package', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nest-testing-'));
    try {
      const file = join(dir, 'require-package.util.mjs');
      const source = readFileSync(
        resolve(__dirname, '../../utils/require-package.util.ts'),
        'utf8',
      );
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      writeFileSync(file, outputText);

      const output = execFileSync(process.execPath, [
        '--input-type=module',
        '--eval',
        `import { canRequireImportedModules } from '${pathToFileURL(file)}';
        console.log(canRequireImportedModules());`,
      ]);
      expect(output.toString().trim()).toBe('true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
