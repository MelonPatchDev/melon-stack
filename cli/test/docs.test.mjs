// Prose never restates a config number (#66, #68, #71). The context limit lives in config
// (`context.limit`, cli/lib/config.mjs) and its one documented row in docs/config.md; skills, agents
// and docs name the key or `melon context`, so the always-loaded copy can't drift from the CLI.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from '../lib/config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCANNED = ['skills', 'agents', 'docs'];
// The config reference: its context.limit row is the one statement in prose, checked against DEFAULTS below.
const REFERENCE = 'docs/config.md';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The configured limit in any spelling: 320k, 320,000, 320_000, 320000, 0.32M. */
function spellings(limit) {
  const k = limit / 1000;
  const forms = [String(limit), limit.toLocaleString('en-US'), limit.toLocaleString('en-US').replace(/,/g, '_'), `${limit / 1e6}M`];
  if (Number.isInteger(k)) forms.push(`${k}k`, `${k} k`, `${k}K`);
  return new RegExp(`(?<![\\w.]|\\d,)(?:${forms.map(escape).join('|')})(?!\\w|,\\d)`);
}

// A token count in thousands: 200k, ~200k, 200,000, 200_000.
const COUNT = String.raw`~?\s*(?:\d+(?:\.\d+)?\s?[kK]\b|\d{1,3}(?:[,_]\d{3})+\b)`;
// Stated as a threshold ("over ~320k", "at about 200k tokens") on a line about the limit…
const AS_THRESHOLD = new RegExp(String.raw`\b(?:over|under|above|below|past|beyond|at|around|about|roughly|near|approximately)\s+${COUNT}|~\s*\d+(?:\.\d+)?\s?[kK]\b`, 'i');
const ABOUT_LIMIT = /\bcontext\b|\bhand(?:s|ing|ed)?[ -]?(?:off|back)\b|\blimit\b|\bstop|compact/i;
// …or as a size of context ("200k tokens of context", "a 250k-token context").
const OF_CONTEXT = new RegExp(`${COUNT}[\\s-]*tokens?(?: of)? context`, 'i');

/** The lines of `text` that state a context limit as a number, given the configured one. */
function restatedLimits(text, limit = DEFAULTS.context.limit) {
  const exact = spellings(limit);
  return text
    .split('\n')
    .map((line, i) => ({ line, at: i + 1 }))
    .filter(({ line }) => exact.test(line) || (AS_THRESHOLD.test(line) && ABOUT_LIMIT.test(line)) || OF_CONTEXT.test(line));
}

function markdown(dir) {
  return readdirSync(join(ROOT, dir), { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => f.endsWith('.md'));
}

test('restatedLimits flags the context limit as a number, the configured one or a stale one', () => {
  for (const line of [
    'If it exits 1 (over ~320k), this milestone is your stopping point.',
    'Run it yourself: under ~320k, resume the same agent with "go"; over, start a fresh one.',
    '- **At ~320k tokens of context, find a good stopping point, write the hand-off and stop.**',
    'At about 200k tokens the orchestrator hands off, because a fresh session is cheaper.',
    '**Around 200k tokens of context,** stop at the next clean point.',
    'Stop and hand back at 320,000 tokens.',
    'The builder works to 320_000 tokens.',
    'A 250k-token context is the most a builder carries.',
    'It keeps you clear of auto-compaction (~400k on 1M-context models).',
  ]) {
    assert.equal(restatedLimits(line).length, 1, line);
  }
});

test('restatedLimits leaves other token counts and the key alone', () => {
  for (const line of [
    'The one repo doc: `docs/agent-map.md`, ≤3k tokens: what lives where.',
    "An agent's cost is roughly context size × number of calls. A 40k-token doc read at the start of a 300-call session costs about 12M input tokens.",
    "melon-stack's own instructions are about 4–6k tokens per role; cached across a 300-call session that is well under 1% of a PR's cost.",
    'At `context.limit` (melon.config.json), find a good stopping point, write the hand-off and stop.',
    'Exit 1 when it is over --limit (default: config context.limit): stop at this milestone.',
  ]) {
    assert.deepEqual(restatedLimits(line), [], line);
  }
});

test('no prose in skills, agents or docs states the context limit as a number', () => {
  const found = SCANNED.flatMap(markdown)
    .filter((f) => f !== REFERENCE)
    .flatMap((f) => restatedLimits(readFileSync(join(ROOT, f), 'utf8')).map(({ at, line }) => `${f}:${at}: ${line.trim().slice(0, 120)}`));
  assert.deepEqual(found, [], 'name `context.limit` or `melon context` instead of the number');
});

test(`${REFERENCE} documents the configured context.limit`, () => {
  const row = readFileSync(join(ROOT, REFERENCE), 'utf8').match(/^\| `context\.limit` \| `(\d+)` \|/m);
  assert.ok(row, `${REFERENCE} has no context.limit row`);
  assert.equal(Number(row[1]), DEFAULTS.context.limit);
});
