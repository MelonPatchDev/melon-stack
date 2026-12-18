// melon finding (#92): an agent's finding lands parked. The end-to-end runs against the fake gh are
// in integration.test.mjs; these pin the argument parsing and the body.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findingBody, triageLine } from '../commands/finding.mjs';
import { parseArgs } from '../melon.mjs';
import { causedBy } from '../lib/rules.mjs';

test('--body, --body-file and --caused-by take the next argument, never a stray positional', () => {
  assert.deepEqual(parseArgs(['x', '--area', 'cli', '--body', 'y', '--caused-by', '12']), {
    positional: ['x'],
    flags: { area: 'cli', body: 'y', 'caused-by': '12' },
  });
  assert.deepEqual(parseArgs(['x', '--body-file', 'f.md', '--area', 'cli']).flags, { 'body-file': 'f.md', area: 'cli' });
});

test('the body is the text, then Caused by when given, and always ends with the agent mark', () => {
  assert.equal(findingBody('  y \n', undefined), 'y\n\n[found by agent]');
  assert.equal(findingBody(undefined, undefined), '[found by agent]');
  const body = findingBody('y', '12');
  assert.equal(body, 'y\n\nCaused by: #12\n\n[found by agent]');
  assert.deepEqual(causedBy(body), [12]);
});

test('the triage line names the rule and the command that ends triage', () => {
  assert.equal(
    triageLine(5),
    "#5 is parked: triage it first. Start it only if it's MVP-path work or a bug on a live user path, or the owner asked; then: gh issue edit 5 --remove-label parked",
  );
});
