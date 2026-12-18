// melon-stack's own CI: M and H PRs need it (melon merge's needsCi reads ci.requiredFor), and the
// workflow it names exists with the triggers melon merge relies on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test("this repo's M and H PRs need CI, from a workflow merge can restart and dispatch", () => {
  const config = loadConfig(ROOT);
  assert.deepEqual(config.ci.requiredFor, ['m', 'h']);
  assert.doesNotMatch(config.$comment, /no CI/i);
  const wf = readFileSync(join(ROOT, '.github', 'workflows', config.ci.workflow), 'utf8');
  // ready_for_review: merge restarts CI by draft → ready; workflow_dispatch: batch CI on main.
  assert.match(wf, /^ {2}pull_request:\n {4}types: \[[^\]]*\bready_for_review\b[^\]]*\]$/m);
  assert.match(wf, /^ {2}push:\n {4}branches: \[main\]$/m);
  assert.match(wf, /^ {2}workflow_dispatch:$/m);
  assert.match(wf, /node-version: 22\b/);
  assert.match(wf, /- run: npm test$/m);
});
