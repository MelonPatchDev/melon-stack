import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globToRegExp, matchesAny } from '../lib/glob.mjs';
import {
  addsMigration,
  causedBy,
  escapeReport,
  closedIssues,
  failureExcerpt,
  focusFiles,
  groupByArea,
  hasMarker,
  hotspotsHeld,
  blankLabels,
  impactSummary,
  labelLine,
  isBelow,
  latestCheck,
  latestVerdict,
  ledgerLine,
  planAgreedAfterPlan,
  localDate,
  maxTier,
  missingSections,
  requiredTier,
  selectChecks,
  tierFromLabels,
  todoViolations,
} from '../lib/rules.mjs';
import { parseArgs } from '../melon.mjs';
import { DEFAULTS, loadConfig } from '../lib/config.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './temp.mjs';

test('globs: ** spans directories, * stays in one segment, {a,b} alternates', () => {
  assert.ok(matchesAny('packages/db/src/schema.ts', ['packages/db/**']));
  assert.ok(matchesAny('README.md', ['**/*.md']));
  assert.ok(matchesAny('docs/a/b.md', ['**/*.md']));
  assert.ok(!matchesAny('packages/dbx/a.ts', ['packages/db/**']));
  assert.ok(matchesAny('apps/web/src/A.tsx', ['apps/**/src/**/*.{ts,tsx}']));
  assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
  assert.ok(matchesAny('docs/SPEC.md', ['docs/SPEC.md']));
});

const tiers = {
  h: ['packages/analytics/src/**', 'packages/db/src/schema.ts'],
  hEdits: ['docs/RULES.md'],
  m: ['packages/contracts/**'],
  sMaxChurn: 100,
  churnIgnore: ['docs/**', '**/*.md', '**/fixtures/**'],
};
const f = (path, additions = 1, deletions = 0) => ({ path, additions, deletions });

test('requiredTier: systemic paths are H; rule-doc edits are H, appends are not', () => {
  assert.equal(requiredTier([f('packages/analytics/src/x.ts')], tiers).tier, 'h');
  assert.equal(requiredTier([f('docs/RULES.md', 5, 0)], tiers).tier, 's');
  const edit = requiredTier([f('docs/RULES.md', 5, 2)], tiers);
  assert.equal(edit.tier, 'h');
  assert.match(edit.reasons[0], /edits existing rules/);
});

test('requiredTier: M for M paths, held hotspots and churn; docs and fixtures do not count', () => {
  assert.equal(requiredTier([f('packages/contracts/a.ts')], tiers).tier, 'm');
  assert.equal(requiredTier([f('apps/web/a.ts', 60, 50)], tiers).tier, 'm');
  assert.equal(requiredTier([f('apps/web/a.ts', 10), f('docs/x.md', 900), f('t/fixtures/y.json', 900)], tiers).tier, 's');
  const held = requiredTier([{ ...f('apps/web/a.ts', 1, 1), status: 'modified' }], tiers, { hotspots: [{ name: 'profile', paths: ['apps/web/**'] }] });
  assert.equal(held.tier, 'm');
  assert.match(held.reasons[0], /hotspot profile/);
  assert.equal(requiredTier([], tiers).tier, 's');
});

// #79: tier by risk and size, not folder. Floors are globs here, except one exact file per list.
const nl = {
  h: ['packages/analytics/**', 'packages/db/schema.ts'],
  hEdits: ['docs/RULES.md'],
  m: ['packages/contracts/**', 'melon.config.json'],
  sMaxChurn: 100,
  churnIgnore: ['docs/**', '**/*.md', '**/fixtures/**'],
  nonLogic: DEFAULTS.tiers.nonLogic,
};
const mod = (path, additions = 1, deletions = 0) => ({ path, additions, deletions, status: 'modified' });

test('requiredTier: non-logic files on a glob M floor stay S; logic files and churn still raise it (#79)', () => {
  const md = requiredTier([mod('packages/contracts/README.md', 30, 5)], nl);
  assert.equal(md.tier, 's');
  assert.deepEqual(md.reasons, ['0 changed lines of code, no logic change on an M or H path', 'packages/contracts/README.md on an M path (not logic: **/*.md)']);
  for (const p of ['packages/contracts/test/a.mjs', 'packages/contracts/src/a.test.ts', 'packages/contracts/src/__tests__/b.ts']) {
    assert.equal(requiredTier([mod(p, 60, 40)], nl).tier, 's', `${p} at sMaxChurn`);
    const over = requiredTier([mod(p, 60, 41)], nl);
    assert.equal(over.tier, 'm', `${p} over sMaxChurn`);
    assert.deepEqual(over.reasons, ['101 changed lines of code (S allows 100)']);
  }
  assert.equal(requiredTier([mod('packages/contracts/schema.json', 3, 3)], nl).tier, 's');
  const logic = requiredTier([mod('packages/contracts/src/a.ts')], nl);
  assert.equal(logic.tier, 'm');
  assert.deepEqual(logic.reasons, ['packages/contracts/src/a.ts (M path)']);
});

test('requiredTier: on a glob H floor, tests alone are S, logic is H; hEdits wins over nonLogic (#79)', () => {
  assert.equal(requiredTier([mod('packages/analytics/test/x.test.ts', 20, 5)], nl).tier, 's');
  assert.equal(requiredTier([mod('packages/analytics/src/x.ts')], nl).tier, 'h');
  const edit = requiredTier([mod('docs/RULES.md', 3, 1)], nl);
  assert.equal(edit.tier, 'h');
  assert.deepEqual(edit.reasons, ['docs/RULES.md (edits existing rules)']);
  assert.equal(requiredTier([mod('docs/RULES.md', 3, 0)], nl).tier, 's');
});

test('requiredTier: an exact floor path keeps its floor for any file; only glob floors exempt non-logic files (#79)', () => {
  const cfg = requiredTier([mod('melon.config.json', 1, 1)], nl);
  assert.equal(cfg.tier, 'm');
  assert.deepEqual(cfg.reasons, ['melon.config.json (M path)']);
  assert.equal(requiredTier([mod('packages/db/schema.ts', 1, 1)], { ...nl, nonLogic: ['**/*.ts'] }).tier, 'h');
});

test('requiredTier: mixed diffs, reasons name only the logic files (#79)', () => {
  assert.equal(requiredTier([mod('packages/contracts/notes.md'), mod('apps/web/a.ts')], nl).tier, 's');
  const both = requiredTier([mod('packages/contracts/src/a.ts'), mod('packages/contracts/notes.md')], nl);
  assert.equal(both.tier, 'm');
  assert.deepEqual(both.reasons, ['packages/contracts/src/a.ts (M path)']);
});

test('requiredTier: a held hotspot raises to M only when a logic file holds it (#79)', () => {
  const hotspots = [{ name: 'guide', paths: ['skills/guide/**'] }];
  const doc = requiredTier([mod('skills/guide/SKILL.md', 2, 2)], nl, { hotspots });
  assert.equal(doc.tier, 's');
  assert.deepEqual(doc.reasons, ['0 changed lines of code, no logic change on an M or H path', 'skills/guide/SKILL.md holds hotspot guide (not logic: **/*.md)']);
  const code = requiredTier([mod('skills/guide/run.mjs', 2, 2)], nl, { hotspots });
  assert.equal(code.tier, 'm');
  assert.deepEqual(code.reasons, ['holds hotspot guide']);
  // Per file: a logic file outside the hotspot doesn't make the doc's hold count.
  assert.equal(requiredTier([mod('skills/guide/SKILL.md', 2, 2), mod('apps/web/a.ts')], nl, { hotspots }).tier, 's');
  // Adding a file holds nothing, as before.
  assert.equal(requiredTier([{ ...mod('skills/guide/new.mjs'), status: 'added' }], nl, { hotspots }).tier, 's');
});

test('tiers.nonLogic: a repo value replaces the default; [] gives the old tiers; unset gives the default (#79)', () => {
  const noJson = DEFAULTS.tiers.nonLogic.filter((g) => g !== '**/*.json');
  assert.equal(requiredTier([mod('packages/contracts/schema.json')], { ...nl, nonLogic: noJson }).tier, 'm');
  assert.equal(requiredTier([mod('packages/contracts/README.md')], { ...nl, nonLogic: [] }).tier, 'm');
  assert.equal(requiredTier([mod('packages/analytics/test/x.test.ts')], { ...nl, nonLogic: [] }).tier, 'h');
  const dir = tempDir('melon-nonlogic-');
  writeFileSync(join(dir, 'melon.config.json'), JSON.stringify({ tiers: { m: ['src/**'] } }));
  assert.deepEqual(loadConfig(dir).tiers.nonLogic, DEFAULTS.tiers.nonLogic);
  writeFileSync(join(dir, 'melon.config.json'), JSON.stringify({ tiers: { nonLogic: ['docs/**'] } }));
  assert.deepEqual(loadConfig(dir).tiers.nonLogic, ['docs/**']);
  assert.deepEqual(DEFAULTS.tiers.nonLogic, [
    '**/test/**', '**/tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*',
    'docs/**', '**/*.md',
    '**/*.json', '**/*.yml', '**/*.yaml', '**/*.toml',
  ]);
});

test('focusFiles: systemic paths, rule edits and hotspots, nothing else', () => {
  const hs = [{ name: 'mappers', paths: ['apps/api/src/mappers.ts'] }];
  const files = [
    { ...f('packages/analytics/src/a.ts', 3, 2), status: 'modified' },
    { ...f('docs/RULES.md', 1, 1), status: 'modified' },
    { ...f('apps/api/src/mappers.ts', 4, 1), status: 'modified' },
    { ...f('apps/web/b.tsx', 40, 0), status: 'modified' },
  ];
  assert.deepEqual(
    focusFiles(files, tiers, hs).map((x) => `${x.path}:${x.churn}:${x.why}`),
    ['packages/analytics/src/a.ts:5:systemic path', 'docs/RULES.md:2:edits existing rules', 'apps/api/src/mappers.ts:5:hotspot mappers'],
  );
});

test('tier labels: one label, comparisons', () => {
  assert.deepEqual(tierFromLabels(['bug', 'tier:m']), { tier: 'm', count: 1 });
  assert.deepEqual(tierFromLabels(['tier:s', 'tier:h']), { tier: null, count: 2 });
  assert.deepEqual(tierFromLabels([]), { tier: null, count: 0 });
  assert.ok(isBelow('s', 'm'));
  assert.ok(!isBelow('h', 'm'));
  assert.equal(maxTier('s', 'h'), 'h');
});

const hotspots = [
  { name: 'contracts', paths: ['packages/contracts/**'], appendOnly: ['packages/contracts/src/index.ts'] },
  { name: 'mappers', paths: ['apps/api/src/mappers.ts'] },
];

test('hotspots: modifying holds, adding or append-only does not', () => {
  assert.deepEqual(hotspotsHeld([{ path: 'packages/contracts/src/new.ts', status: 'added', deletions: 0 }], hotspots), []);
  assert.deepEqual(hotspotsHeld([{ path: 'packages/contracts/src/index.ts', status: 'modified', deletions: 0 }], hotspots), []);
  assert.deepEqual(hotspotsHeld([{ path: 'packages/contracts/src/index.ts', status: 'modified', deletions: 1 }], hotspots), ['contracts']);
  assert.deepEqual(
    hotspotsHeld(
      [
        { path: 'apps/api/src/mappers.ts', status: 'modified', deletions: 3 },
        { path: 'packages/contracts/src/trade.ts', status: 'removed', deletions: 40 },
      ],
      hotspots,
    ),
    ['contracts', 'mappers'],
  );
});

test('migrations: only an added file under the paths counts', () => {
  const m = { paths: ['packages/db/drizzle/*.sql'] };
  assert.ok(addsMigration([{ path: 'packages/db/drizzle/0007_x.sql', status: 'added' }], m));
  assert.ok(!addsMigration([{ path: 'packages/db/drizzle/0006_x.sql', status: 'modified' }], m));
});

const body = `Closes #127

**Plan:** read bond wording.

**State:** ready for gate.

**Data:** none

## Impact
**What changes and why it matters:** bond and preferred lines no longer map as the issuer's stock. Bonds become unmappable.
**What it unlocks:** #107.

## Decisions
- x

Ledger: builder ~220k / reviewer ~134k tokens`;

test('PR body: sections as headings or bold labels', () => {
  assert.deepEqual(missingSections(body, ['Plan', 'State', 'Data', 'Impact', 'Decisions']), []);
  assert.deepEqual(missingSections(body, ['Unconfirmed facts']), ['Unconfirmed facts']);
});

test('closedIssues reads every closing keyword form', () => {
  assert.deepEqual(closedIssues(body), [127]);
  assert.deepEqual(closedIssues('Fixes #3, #4 and resolves #9'), [3, 4, 9]);
  assert.deepEqual(closedIssues('Refs #3'), []);
});

test('impactSummary: first sentence of the first Impact point; ledger line', () => {
  assert.equal(impactSummary(body, 'What changes and why it matters'), "bond and preferred lines no longer map as the issuer's stock.");
  assert.equal(impactSummary('**Idea:** Bonds map as bonds. More detail.'), 'Bonds map as bonds.');
  assert.equal(impactSummary('nothing here'), null);
  assert.equal(ledgerLine(body), 'builder ~220k / reviewer ~134k tokens');
  assert.equal(ledgerLine('Ledger: <!-- optional; the orchestrator passes --ledger -->'), null);
  assert.equal(ledgerLine('**Ledger:** builder 1M'), 'builder 1M');
});

test('todoViolations: only added lines, issue-numbered TODOs pass', () => {
  const file = {
    path: 'a.ts',
    patch: '@@ -1,2 +1,4 @@\n const a = 1;\n+// TODO fix this\n+// TODO(#12) later\n-// TODO removed\n+// TODO #13 ok',
  };
  const pattern = '\\bTODO\\b(?!\\s*[(:]?\\s*#\\d+)';
  assert.deepEqual(todoViolations(file, pattern), [{ path: 'a.ts', line: 2, text: '// TODO fix this' }]);
});

test('verdicts, check records and markers: the latest wins', () => {
  const comments = [
    { body: 'TEST PLAN\n- case 1', createdAt: '1' },
    { body: 'REVIEW VERDICT: CHANGES @ abc1234\n...', createdAt: '2' },
    { body: 'MELON CHECK: PASS @ deadbeef (full: lint, test)', createdAt: '3' },
    { body: 'REVIEW VERDICT: APPROVE @ 0123456789abcdef\n[reviewer #5]', createdAt: '4' },
  ];
  assert.equal(latestVerdict(comments).verdict, 'APPROVE');
  assert.equal(latestVerdict(comments).sha, '0123456789abcdef');
  assert.deepEqual(latestCheck(comments), { result: 'PASS', sha: 'deadbeef', mode: 'full: lint, test', createdAt: '3' });
  assert.ok(hasMarker(comments, 'TEST PLAN'));
  assert.ok(!hasMarker(comments, 'PLAN AGREED'));
  assert.equal(latestVerdict([]), null);
});

const checks = [
  { name: 'lint', run: 'x', docsOnly: true },
  { name: 'test', run: 'x' },
  { name: 'e2e', run: 'x', paths: ['apps/web/**'] },
];

test('selectChecks: path filters, docs-only, full', () => {
  const docs = ['docs/**', '**/*.md'];
  assert.deepEqual(selectChecks(checks, ['docs/a.md'], { docsOnlyGlobs: docs }).map((c) => c.name), ['lint']);
  assert.deepEqual(selectChecks(checks, ['packages/x.ts'], { docsOnlyGlobs: docs }).map((c) => c.name), ['lint', 'test']);
  assert.deepEqual(selectChecks(checks, ['apps/web/a.tsx'], { docsOnlyGlobs: docs }).map((c) => c.name), ['lint', 'test', 'e2e']);
  assert.deepEqual(selectChecks(checks, [], { docsOnlyGlobs: docs }), []);
  assert.equal(selectChecks(checks, [], { full: true }).length, 3);
});

test('failureExcerpt keeps error lines and strips colour codes', () => {
  const out = 'ok 1\n\x1b[31mFAIL src/a.test.ts\x1b[0m\nok 2\nAssertionError: expected 1 to be 2';
  assert.equal(failureExcerpt(out), 'FAIL src/a.test.ts\nAssertionError: expected 1 to be 2');
  assert.equal(failureExcerpt('a\nb\nc', { tail: 2 }), 'b\nc');
});

test('localDate uses the configured zone', () => {
  const late = new Date('2026-11-18T03:30:00Z'); // 22:30 on the 17th in New York
  assert.equal(localDate(late, 'America/New_York'), '2026-11-17');
  assert.equal(localDate(late, 'UTC'), '2026-11-18');
});

test('groupByArea', () => {
  const g = groupByArea([
    { number: 1, labels: ['area:web'] },
    { number: 2, labels: ['bug'] },
    { number: 3, labels: ['area:web'] },
  ]);
  assert.deepEqual([...g.keys()], ['web', '(no area)']);
  assert.equal(g.get('web').length, 2);
});

test('parseArgs: value flags take the next word, others are booleans', () => {
  assert.deepEqual(parseArgs(['12', '--fix', '--ledger', 'b ~1k', '--min=4']), {
    positional: ['12'],
    flags: { fix: true, ledger: 'b ~1k', min: '4' },
  });
  assert.deepEqual(parseArgs(['--full', '--record', '7']), { positional: [], flags: { full: true, record: '7' } });
});

test('causedBy: "Caused by", "Regressed in", "Introduced in" lines', () => {
  assert.deepEqual(causedBy('Totals are off.\n**Caused by:** #12, #14\n- Regressed in #3'), [12, 14, 3]);
  assert.deepEqual(causedBy('Seen after #12 merged'), []);
});

test('escapeReport: escape rate per tier of the PRs that caused later issues', () => {
  const merged = [
    { number: 1, labels: ['tier:s'] },
    { number: 2, labels: ['tier:m'] },
    { number: 3, labels: ['tier:m'] },
    { number: 4, labels: [] },
  ];
  const issues = [
    { number: 50, body: 'Caused by: #2' },
    { number: 51, body: 'Caused by: #2' },
    { number: 52, body: 'Caused by: #99' }, // merged before the window
  ];
  assert.deepEqual(escapeReport(merged, issues), {
    s: { merged: 1, escaped: [] },
    m: { merged: 2, escaped: [{ pr: 2, issues: [50, 51] }] },
    '?': { merged: 1, escaped: [] },
  });
});

test('labelLine and blankLabels: the change questions in a PR body', () => {
  const b = '## Impact\n**Idea:** shows every row. More.\n**System:** none\n**Patterns:** <!-- placeholder -->\n**Long term:**\n';
  assert.equal(labelLine(b, 'System'), 'none');
  assert.equal(labelLine(b, 'Patterns'), '');
  assert.equal(labelLine(b, 'Missing'), null);
  assert.deepEqual(blankLabels(b, ['Idea', 'System', 'Patterns', 'Long term']), ['Patterns', 'Long term']);
  assert.equal(impactSummary(b, 'Idea'), 'shows every row.');
});

test('labelLine: an answer on the next line counts; another label there does not', () => {
  assert.equal(labelLine('**Idea:**\nAdds the export.\n**System:** none', 'Idea'), 'Adds the export.');
  assert.equal(labelLine('**Idea:**\n**System:** none', 'Idea'), '');
  assert.equal(labelLine('**Idea:** <!-- hint -->\n## Acceptance', 'Idea'), '');
});

test('planAgreedAfterPlan: agreement must follow the first TEST PLAN', () => {
  assert.equal(planAgreedAfterPlan([{ body: 'TEST PLAN', createdAt: '1' }, { body: 'PLAN AGREED', createdAt: '2' }]), true);
  assert.equal(planAgreedAfterPlan([{ body: 'PLAN AGREED', createdAt: '1' }, { body: 'TEST PLAN', createdAt: '2' }]), false);
  assert.equal(planAgreedAfterPlan([{ body: 'PLAN AGREED', createdAt: '1' }]), false);
});

test('markers count at the start of a comment, in every reader', () => {
  const at = (body) => [{ body, createdAt: '1' }];
  const sha = 'abc1234';
  for (const [marker, read] of [
    [`REVIEW VERDICT: APPROVE @ ${sha}`, (c) => latestVerdict(c) !== null],
    [`MELON CHECK: PASS @ ${sha} (full: test)`, (c) => latestCheck(c) !== null],
    ['TEST PLAN for #1', (c) => hasMarker(c, 'TEST PLAN')],
    ['PLAN AGREED', (c) => planAgreedAfterPlan([{ body: 'TEST PLAN', createdAt: '0' }, ...c])],
  ]) {
    assert.equal(read(at(`${marker}\nmore`)), true, marker);
    assert.equal(read(at(`Notes\n${marker}`)), false, marker);
  }
});
