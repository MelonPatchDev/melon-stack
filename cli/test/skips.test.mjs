// Counting skipped tests from the runners' own summaries.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { skippedTests } from '../lib/skips.mjs';
import { tempDir } from './temp.mjs';

test('skippedTests reads Vitest and Jest summaries, coloured, prefixed and several in one run', () => {
  const vitest = ' Test Files  1 passed | 1 skipped (2)\n      Tests  1 passed | 3 skipped | 1 todo (5)\n   Start at  11:33:08\n';
  assert.equal(skippedTests(vitest), 3, 'tests, not files');
  assert.equal(skippedTests('      Tests  12 passed (12)\n'), 0);
  assert.equal(skippedTests(' \u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[2m | \u001b[22m\u001b[33m2 skipped\u001b[39m\u001b[90m (3)\u001b[39m\n'), 2);
  assert.equal(skippedTests('Tests:       2 skipped, 1 passed, 3 total\n'), 2);
  assert.equal(skippedTests(`packages/a test:       Tests  1 passed | 1 skipped (2)\npackages/b test:       Tests  4 skipped (4)\n`), 5);
  for (const other of ['', 'lint ok\n', 'Tests skipped: see the wiki\n', '3 skipped\n']) assert.equal(skippedTests(other), null, other);
});

test('skippedTests reads node --test itself, a suite skipped whole and a skip with a reason included', () => {
  const file = join(tempDir('skips-'), 'x.test.mjs');
  const run = (body, reporter) => {
    writeFileSync(file, `import { describe, test } from 'node:test';\n${body}`);
    const { NODE_TEST_CONTEXT, ...env } = process.env; // a test run inside a test run reports differently
    return spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, file], { encoding: 'utf8', env }).stdout;
  };
  for (const reporter of ['spec', 'tap']) {
    assert.equal(skippedTests(run("test('a', () => {});", reporter)), 0, reporter);
    assert.equal(skippedTests(run("test.skip('a', () => {}); test('b', { skip: 'no database' }, () => {}); describe.skip('s', () => { test('c', () => {}); });", reporter)), 3, reporter);
  }
});
