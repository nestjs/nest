import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const packagesDir = resolve(__dirname, '..', '..');
const packageNames = readdirSync(packagesDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name);

describe('package.json "exports" map', () => {
  let sandboxDir: string;
  let sandboxRequire: NodeJS.Require;

  beforeAll(() => {
    sandboxDir = realpathSync(mkdtempSync(join(tmpdir(), 'nest-exports-')));
    for (const name of packageNames) {
      const target = join(sandboxDir, 'node_modules', '@nestjs', name);
      mkdirSync(target, { recursive: true });
      copyFileSync(
        join(packagesDir, name, 'package.json'),
        join(target, 'package.json'),
      );
    }
    sandboxRequire = createRequire(join(sandboxDir, 'index.js'));
  });

  afterAll(() => {
    rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('should cover every published package', () => {
    expect(packageNames).toEqual(
      expect.arrayContaining(['common', 'core', 'testing']),
    );
  });

  it.each(packageNames)(
    'should allow resolving "@nestjs/%s/package.json"',
    name => {
      const pkgPath = `@nestjs/${name}/package.json`;
      expect(sandboxRequire.resolve(pkgPath)).toBe(
        join(sandboxDir, 'node_modules', '@nestjs', name, 'package.json'),
      );
      expect(sandboxRequire(pkgPath).name).toBe(`@nestjs/${name}`);
    },
  );

  it.each([
    'common/decorators',
    'common/enums',
    'common/exceptions',
    'common/interfaces',
    'common/pipes',
    'common/services',
    'core/helpers/interfaces',
    'core/injector/internal-core-module',
    'core/router',
    'microservices/enums',
    'microservices/interfaces',
    'platform-express/multer',
    'platform-fastify/multipart',
    'websockets/interfaces',
  ])('should allow resolving the "@nestjs/%s" directory', path => {
    const directory = join(sandboxDir, 'node_modules', '@nestjs', path);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'index.js'), '');

    expect(sandboxRequire.resolve(`@nestjs/${path}`)).toBe(
      join(directory, 'index.js'),
    );
  });

  it.each(packageNames)(
    'should only list existing directories of "@nestjs/%s"',
    name => {
      const exportsMap = sandboxRequire(`@nestjs/${name}/package.json`).exports;
      const directories = Object.keys(exportsMap).filter(path =>
        exportsMap[path].endsWith('/index.js'),
      );

      for (const path of directories.filter(path => path !== '.')) {
        expect(exportsMap[path]).toBe(`${path}/index.js`);
        expect(existsSync(join(packagesDir, name, path, 'index.ts'))).toBe(
          true,
        );
      }
    },
  );
});
