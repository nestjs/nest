import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('caps connection attempts and retry waits at the readiness deadline', t => {
  const root = mkdtempSync(join(tmpdir(), 'nest-rabbitmq-wait-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const script = join(root, 'wait.mjs');
  copyFileSync(new URL('./wait-for-rabbitmq.js', import.meta.url), script);
  const amqplib = join(root, 'node_modules', 'amqplib');
  mkdirSync(amqplib, { recursive: true });
  writeFileSync(
    join(amqplib, 'package.json'),
    '{"type":"module","exports":"./index.js"}',
  );
  writeFileSync(
    join(amqplib, 'index.js'),
    `export default {
      async connect(url, options) {
        if (options?.timeout > 0 && options.timeout <= 100) {
          console.log('received bounded connection timeout');
        }
        throw new Error('broker unavailable');
      }
    };`,
  );

  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    timeout: 3000,
    env: {
      ...process.env,
      RABBITMQ_WAIT_INTERVAL_MS: '5000',
      RABBITMQ_WAIT_TIMEOUT_MS: '100',
    },
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /received bounded connection timeout/);
  assert.match(result.stderr, /Timed out .* after 100ms/);
});
