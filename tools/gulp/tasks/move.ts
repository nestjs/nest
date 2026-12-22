import { dest, src, task } from 'gulp';
import { join } from 'node:path';
import { samplePath } from '../config.js';
import { containsPackageJson, getDirs } from '../util/task-helpers.js';

function getDistFiles() {
  return src([
    'packages/**/*.js',
    'packages/**/*.d.ts',
    'packages/**/package.json',
  ]);
}

/**
 * Moves the compiled nest files into "node_module" folder.
 */
function moveToNodeModules() {
  return getDistFiles().pipe(dest('node_modules/@nestjs'));
}

/**
 * Moves the compiled nest files into the `samples/*` dirs.
 */
function moveToSamples() {
  const samplesDirs = getDirs(samplePath);

  /**
   * Flatten the sampleDirs
   * If a sample dir contains does not contain a package.json
   * Push the subDirs into the destinations instead
   */
  const flattenedSampleDirs: string[] = [];

  for (const sampleDir of samplesDirs) {
    if (containsPackageJson(sampleDir)) {
      flattenedSampleDirs.push(sampleDir);
    } else {
      flattenedSampleDirs.push(...getDirs(sampleDir));
    }
  }

  return flattenedSampleDirs.reduce(
    (distFile, dir) => distFile.pipe(dest(join(dir, '/node_modules/@nestjs'))),
    getDistFiles(),
  );
}

task('move:node_modules', moveToNodeModules);
task('move:samples', moveToSamples);
