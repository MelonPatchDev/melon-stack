// The suite leaves nothing in the temp folder, and removes only folders it made.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { removeLeftovers, tempDir } from './temp.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('a process that fails still removes its temp folders', () => {
  const base = tempDir('base-');
  const script = `
    const { tempDir } = await import(${JSON.stringify(join(here, 'temp.mjs'))});
    const { writeFileSync } = await import('node:fs');
    writeFileSync(tempDir('a-') + '/f', 'x');
    console.log(tempDir('b-'));
    throw new Error('on purpose');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /melon-test-\d+-\w{6}\/b-/);
  assert.deepEqual(readdirSync(base), []);
});

test('only old folders of processes that are gone are removed', () => {
  const base = tempDir('base-');
  const gone = spawnSync('true').pid;
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const make = (name, when) => {
    mkdirSync(join(base, name));
    writeFileSync(join(base, name, 'f'), 'x');
    if (when) utimesSync(join(base, name), when, when);
    return name;
  };
  make(`melon-test-${gone}-abc123`, old); // the only leftover
  const kept = [
    make(`melon-test-${gone}-def456`), // under a day old
    make(`melon-test-${process.pid}-abc123`, old), // still running
    make('melon-it-abc123', old), // not one of these folders
    make(`melon-test-${gone}-abc123-notes`, old),
  ];
  removeLeftovers(base);
  assert.deepEqual(readdirSync(base).sort(), kept.sort());
});

test('every test makes its temp folders with tempDir', () => {
  const direct = readdirSync(here).filter((f) => f.endsWith('.test.mjs') && /^(?!\s*\/\/).*\b(mkdtemp|tmpdir)(Sync)?\(/m.test(readFileSync(join(here, f), 'utf8')));
  assert.deepEqual(direct, []);
});
