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

test('compose leaves the image to start the door', () => {
  const compose = readFileSync(new URL('./docker-compose.yml', import.meta.url), 'utf8');
  // The charter-door service: its name, then every line indented under it.
  const door = compose.match(/^  charter-door:\n(?:(?: {4}.*)?\n)+/m)?.[0];
  assert.match(door, /container_name: charter-door/);
  assert.doesNotMatch(door, /^ {4}(command|entrypoint):/m);
});
