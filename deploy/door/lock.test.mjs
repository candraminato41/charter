// One door for one data folder: the image starts the door under a lock on /data, so a second door on that folder ends with 75.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the image starts the door under the lock', () => {
  const dockerfile = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8');
  const cmd = dockerfile.split('\n').filter((line) => line.startsWith('CMD ')).at(-1);
  assert.deepEqual(JSON.parse(cmd.slice(4)), [
    'flock', '--verbose', '--no-fork', '--nonblock', '--conflict-exit-code', '75', '/data/door.lock',
    'node', 'dist/door/main.js',
  ]);
});
