// End-to-end runs of the commands that write to GitHub, against a real git repo (with a local bare
// "origin" holding refs/pull/<n>/head) and a fake `gh` that keeps state in a JSON file.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeProjectDir } from '../lib/ledger.mjs';
import { causedBy } from '../lib/rules.mjs';
import { tempDir } from './temp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'melon.mjs');
const FAKE = join(here, 'fake-gh');

function setup() {
  const tmp = tempDir('melon-it-');
  const env = {
    ...process.env,
    HOME: tmp, // keeps melon ledger away from the real ~/.claude
    MELON_LOCK_DIR: tmp, // keeps the machine-wide melon check lock away from real checks
    PATH: `${FAKE}:${process.env.PATH}`,
    FAKE_GH_STATE: join(tmp, 'gh-state.json'),
    FAKE_GH_LOG: join(tmp, 'gh-log.jsonl'),
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const work = join(tmp, 'work');
  const g = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')], { env });
  mkdirSync(work);
  g('init', '-q', '-b', 'main');
  writeFileSync(
    join(work, 'melon.config.json'),
    JSON.stringify({
      checks: [{ name: 'unit', run: 'echo unit ok' }],
      tiers: { h: ['core/**'], m: ['src/b.js'], sMaxChurn: 50 },
      pr: { requiredSections: ['Plan', 'State', 'Impact'] },
      ci: { workflow: 'ci.yml', requiredFor: ['m', 'h'], batchAfterSMerges: 2 },
      areas: ['web'],
    }),
  );
  writeFileSync(join(work, '.gitignore'), '.melon/\n');
  mkdirSync(join(work, 'src'));
  writeFileSync(join(work, 'src', 'a.js'), 'x\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', join(tmp, 'origin.git'));
  g('push', '-q', 'origin', 'main');

  // PR 7 (S): a two-line change.
  g('checkout', '-qb', '7-small');
  writeFileSync(join(work, 'src', 'a.js'), 'x\ny\n');
  g('commit', '-qam', 'fix a');
  g('push', '-q', 'origin', 'HEAD:refs/pull/7/head');
  g('push', '-q', 'origin', 'HEAD:refs/pull/9/head');
  const sha7 = g('rev-parse', 'HEAD');

  // PR 10: edits the same line as PR 7 (a textual conflict between two open PRs).
  g('checkout', '-q', 'main');
  g('checkout', '-qb', '10-other');
  writeFileSync(join(work, 'src', 'a.js'), 'x\nz\n');
  g('commit', '-qam', 'other a');
  g('push', '-q', 'origin', 'HEAD:refs/pull/10/head');
  const sha10 = g('rev-parse', 'HEAD');

  // PR 8 (M): reviewed at A, then main moves and is merged in (a merge commit only).
  g('checkout', '-q', 'main');
  g('checkout', '-qb', '8-feature');
  writeFileSync(join(work, 'src', 'b.js'), 'feature\n');
  g('add', '.');
  g('commit', '-qm', 'feature');
  const shaA = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'main');
  mkdirSync(join(work, 'docs'));
  writeFileSync(join(work, 'docs', 'x.md'), 'doc\n');
  g('add', '.');
  g('commit', '-qm', 'docs');
  g('push', '-q', 'origin', 'main');
  g('checkout', '-q', '8-feature');
  g('merge', '-q', '--no-edit', 'main');
  g('push', '-q', 'origin', 'HEAD:refs/pull/8/head');
  const shaM = g('rev-parse', 'HEAD');
  g('fetch', '-q', 'origin');
  g('checkout', '-q', '7-small');

  const body = (n) =>
    `Closes #${n}\n\n**Plan:** p\n\n**State:** ready for gate\n\n## Impact\n**Idea:** the list now shows every row. More text.\n**System:** none\n**Patterns:** follows the list pattern\n**Long term:** nothing hard to change\n`;
  const pr = (number, extra) => ({
    number,
    title: `PR ${number}`,
    body: body(number + 100),
    labels: [],
    headRefName: '',
    headRefOid: '',
    baseRefName: 'main',
    isDraft: false,
    state: 'OPEN',
    comments: [],
    statusCheckRollup: [],
    updatedAt: new Date().toISOString(),
    url: '',
    ...extra,
  });
  const issue = (number, labels = [], comments = [], body = '') => ({ number, title: `Issue ${number}`, body, labels, state: 'OPEN', comments, updatedAt: new Date().toISOString() });
  writeFileSync(
    env.FAKE_GH_STATE,
    JSON.stringify({
      prs: {
        7: pr(7, { labels: ['tier:s'], headRefName: '7-small', headRefOid: sha7 }),
        8: pr(8, {
          labels: ['tier:m'],
          headRefName: '8-feature',
          headRefOid: shaM,
          isDraft: true,
          comments: [{ body: `REVIEW VERDICT: APPROVE @ ${shaA}\n- T1 ✓\n[reviewer #108]`, createdAt: '2026-01-01' }],
        }),
        9: pr(9, { labels: [], headRefName: '9-x', headRefOid: sha7 }),
        10: pr(10, { labels: ['tier:s', 'parked'], headRefName: '10-other', headRefOid: sha10 }),
      },
      files: {
        7: [{ filename: 'src/a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n x\n+y' }],
        8: [{ filename: 'src/b.js', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+feature' }],
        9: [{ filename: 'src/b.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n x\n+// TODO later' }],
      },
      issues: {
        107: issue(107, ['tier:s', 'status:ready'], [], 'Depends on: #109'),
        108: issue(108, [], [
          { body: 'TEST PLAN for #108\n- T1 · it works · unit · AC1', createdAt: '1' },
          { body: 'PLAN AGREED (settled by orchestrator)\n[orchestrator]', createdAt: '2' },
        ]),
        109: issue(109, ['tier:m', 'status:ready']),
        300: issue(300, ['decisions']),
        301: issue(301, ['owner-attention']),
        302: issue(302, ['direction']),
        20: issue(20, ['found-by-agent', 'area:web']),
        21: issue(21, ['bug', 'area:web', 'tier:s']),
        22: issue(22, ['found-by-agent', 'area:web']),
        23: issue(23, ['found-by-agent', 'area:web', 'tier:m']),
      },
      labels: ['bug', 'tier:s'],
    }),
  );
  writeFileSync(env.FAKE_GH_LOG, '');

  const run = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const calls = () =>
    readFileSync(env.FAKE_GH_LOG, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l).join(' '));
  const state = () => JSON.parse(readFileSync(env.FAKE_GH_STATE, 'utf8'));
  const setState = (fn) => {
    const s = state();
    fn(s);
    writeFileSync(env.FAKE_GH_STATE, JSON.stringify(s));
  };
  return { run, calls, state, setState, work, sha7, sha10, shaA, shaM, g };
}

test('S tier: gate needs recorded checks; merge squashes, logs and dispatches batch CI', () => {
  const t = setup();
  let r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /✗ checks recorded for the head — run `melon check --record <pr>`/);

  r = t.run('check', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[7].comments[0].body, new RegExp(`^MELON CHECK: PASS @ ${t.sha7} \\(changed: unit\\)`));

  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);

  r = t.run('merge', '7');
  assert.equal(r.code, 0, r.out);
  const s = t.state();
  assert.equal(s.prs[7].state, 'MERGED');
  assert.equal(s.prs[7].mergedSubject, 'PR 7 (#7)');
  const log = Object.values(s.issues).find((i) => i.labels.includes('daily-log'));
  assert.ok(log, 'daily-log issue created');
  assert.match(log.comments[0].body, /^- #7 the list now shows every row\. \(no transcripts found, 0 rounds, 0 findings\)/);
  // Only the remote branch is deleted (by git); the local one may be checked out in a worktree.
  assert.ok(t.calls().some((c) => c.startsWith(`pr merge 7 --squash --match-head-commit ${t.sha7}`)));
  assert.ok(!t.calls().some((c) => c.includes('--delete-branch')));
  assert.match(r.out, /S merges since CI covered main: 1\/2/);
  assert.ok(!t.calls().some((c) => c.startsWith('workflow run')));

  // A second S merge reaches the batch size and dispatches CI on main.
  t.setState((st) => {
    st.prs[7].state = 'OPEN';
  });
  r = t.run('merge', '7', '--ledger', 'manual');
  assert.equal(r.code, 0, r.out);
  assert.ok(t.calls().includes('workflow run ci.yml --ref main'));
  assert.equal(Object.values(t.state().issues).filter((i) => i.labels.includes('daily-log')).length, 1, 'reuses today\'s log');
});

test('M tier: settled plan + approval through a merge commit; draft → ready → re-ready → merge', () => {
  const t = setup();
  let r = t.run('gate', '8');
  assert.equal(r.code, 0, r.out); // APPROVE @ A covers head M: the only later commit is a merge
  assert.match(r.out, /reviewer approves the head — APPROVE @/);

  r = t.run('merge', '8');
  assert.equal(r.code, 3, r.out);
  assert.ok(t.calls().includes('pr ready 8'));
  assert.equal(t.state().prs[8].isDraft, false);

  // Ready, but a run on the head isn't on the PR yet (queued) or never will be (dispatched):
  // wait for it instead of starting another, which would cancel it.
  const head = t.state().prs[8].headRefOid;
  t.setState((s) => {
    s.runs = { [head]: [{ status: 'in_progress', event: 'workflow_dispatch' }] };
  });
  let before = t.calls().length;
  r = t.run('merge', '8');
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /CI is still running on .* \(workflow_dispatch\)/);
  assert.ok(t.calls().includes(`run list --workflow ci.yml --commit ${head} --json status,event --limit 20`));
  assert.ok(!t.calls().slice(before).some((c) => c.startsWith('pr ready') || c.startsWith('workflow run')), 'nothing restarted');

  // Ready, and no unfinished run on the head: draft and back fires ready_for_review on the PR;
  // never a dispatch, whose run the PR's checks don't list (the loop in #2).
  t.setState((s) => {
    s.runs = { [head]: [{ status: 'completed', event: 'workflow_dispatch' }] };
  });
  before = t.calls().length;
  r = t.run('merge', '8');
  assert.equal(r.code, 3, r.out);
  const after = t.calls().slice(before);
  assert.deepEqual(after.filter((c) => c.startsWith('pr ready')), ['pr ready 8 --undo', 'pr ready 8']);
  assert.ok(!after.some((c) => c.startsWith('workflow run')));
  assert.equal(t.state().prs[8].isDraft, false);

  t.setState((s) => {
    s.prs[8].statusCheckRollup = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }];
  });
  r = t.run('merge', '8');
  assert.equal(r.code, 1, r.out);
  assert.ok(t.calls().includes('pr ready 8 --undo'));

  t.setState((s) => {
    s.prs[8].isDraft = false;
    s.prs[8].statusCheckRollup = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  });
  r = t.run('merge', '8', '--ledger', 'b 1k');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.state().prs[8].state, 'MERGED');
});

/** PR 8 (M, approved) checked out in a repo whose ci.requiredFor leaves its tier out. */
function mWithoutRequiredCi() {
  const t = setup();
  t.g('checkout', '-q', '8-feature');
  const file = join(dirname(t.work), 'config.json');
  const cfg = JSON.parse(readFileSync(join(t.work, 'melon.config.json'), 'utf8'));
  cfg.ci.requiredFor = [];
  writeFileSync(file, JSON.stringify(cfg));
  // Not a change of the PR's own, so the tree stays clean for --record.
  t.g('update-index', '--skip-worktree', 'melon.config.json');
  writeFileSync(join(t.work, 'melon.config.json'), readFileSync(file));
  const record = (body) => t.setState((s) => s.prs[8].comments.push({ body, createdAt: '2026-01-02' }));
  const refused = (re) => {
    const before = t.calls().length;
    const r = t.run('merge', '8', '--ledger', 'x');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
    assert.equal(t.state().prs[8].state, 'OPEN');
    assert.ok(!t.calls().slice(before).some((c) => /^(pr (ready|merge|comment)|workflow run)/.test(c)), 'nothing written');
  };
  return { ...t, record, refused };
}

test('merge: M/H where CI is not required needs a full check recorded for the head', () => {
  const t = mWithoutRequiredCi();
  const fix = /In its worktree: melon check --full --record 8, then run again\./;
  t.refused(/^Blocked: no full check for #8 at \w{9} \(none recorded\)\./m);
  t.refused(fix);

  // The path-selected run proves less than the full one.
  let r = t.run('check', '--record', '8');
  assert.equal(r.code, 0, r.out);
  t.refused(/\(recorded: PASS changed: unit\)/);
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit; not run: db)`);
  t.refused(/\(recorded: PASS full: unit; not run: db\)/);
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit; skipped: e2e)`);
  t.refused(/\(recorded: PASS full: unit; skipped: e2e\)/);

  r = t.run('check', '--full', '--record', '8');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[8].comments.at(-1).body, new RegExp(`^MELON CHECK: PASS @ ${t.shaM} \\(full: unit\\)`));
  // A later failure on the same head outweighs it; a later partial pass takes nothing away.
  t.record(`MELON CHECK: FAIL @ ${t.shaM} (changed: unit; failed: unit)`);
  t.refused(/\(recorded: FAIL changed: unit; failed: unit\)/);
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit)`);
  t.record(`MELON CHECK: PASS @ ${t.shaM} (changed: unit)`);
  r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.state().prs[8].state, 'MERGED');
});

test('merge: a full check recorded before main was merged in is not for this head', () => {
  const t = mWithoutRequiredCi();
  t.record(`MELON CHECK: PASS @ ${t.shaA} (full: unit)`); // covers() would accept it: only a merge since
  t.refused(/no full check for #8 at \w{9} \(none recorded\)/);
});

test('merge: a passing CI run on the head stands in for the recorded full check', () => {
  const t = mWithoutRequiredCi();
  const runs = (...list) => t.setState((s) => {
    s.runs = { [t.shaM]: list };
  });
  runs({ status: 'completed', conclusion: 'failure', event: 'pull_request' }, { status: 'completed', conclusion: 'success', event: 'pull_request' });
  t.refused(/no full check for #8/); // the newest run counts
  runs({ status: 'completed', conclusion: 'skipped', event: 'pull_request' });
  t.refused(/no full check for #8/);
  runs({ status: 'completed', conclusion: 'success', event: 'pull_request' });
  t.setState((s) => {
    s.failOn = ['run list'];
  });
  t.refused(/CI not read/);
  t.setState((s) => {
    s.failOn = [];
  });
  const r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
});

test('merge: M/H refuses a head without the tip of main, also where CI is not required', () => {
  const t = mWithoutRequiredCi();
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit)`);
  t.g('push', '-q', 'origin', `${t.g('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'moved')}:refs/heads/main`);
  t.refused(/^Blocked: #8 doesn't contain the latest main\. In its worktree: git merge origin\/main, push, then run again\.$/m);
});

test("merge: M/H refuses a head without the tip of the PR's own base branch", () => {
  const t = setup(); // CI required here: the rule holds with it too
  t.g('push', '-q', 'origin', `${t.g('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'release work')}:refs/heads/release`);
  t.setState((s) => {
    Object.assign(s.prs[8], { baseRefName: 'release', isDraft: false, statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  });
  let r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^Blocked: #8 doesn't contain the latest release\. In its worktree: git merge origin\/release, push, then run again\.$/m);
  t.setState((s) => {
    s.prs[8].baseRefName = 'gone';
  });
  r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^Blocked: couldn't read gone from origin/m);
});

test("merge: with required CI, an M PR to another branch needs that branch's tip, not main's, and leaves the S count alone", () => {
  const t = setup();
  t.g('push', '-q', 'origin', 'origin/main:refs/heads/release');
  t.g('push', '-q', 'origin', `${t.g('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'main moved')}:refs/heads/main`);
  t.setState((s) => {
    Object.assign(s.prs[8], { baseRefName: 'release', isDraft: false, statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  });
  const count = join(t.work, '.git', 'melon-state.json');
  writeFileSync(count, JSON.stringify({ sMergesSinceMainCi: 1 }));
  const r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.state().prs[8].state, 'MERGED');
  assert.equal(JSON.parse(readFileSync(count, 'utf8')).sMergesSinceMainCi, 1, 'its CI did not cover main');
  assert.ok(!t.calls().some((c) => c.startsWith('workflow run')));
});

test('merge: an S PR that needs CI must still contain main', () => {
  const t = setup(); // PR 7 was cut before main moved
  t.setState((s) => s.prs[7].comments.push({ body: `MELON CHECK: PASS @ ${t.sha7} (changed: unit; not run: db)`, createdAt: '2026-01-02' }));
  const r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^Blocked: #7 doesn't contain the latest main\./m);
});

test('merge: a base that moves while merge runs is seen before the merge', () => {
  const t = mWithoutRequiredCi();
  const moved = t.g('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'moved');
  t.setState((s) => {
    s.prs[8].isDraft = false;
    s.runs = { [t.shaM]: [{ status: 'completed', conclusion: 'success', event: 'pull_request' }] };
    s.onCall = { 'run list': `git push -q origin ${moved}:refs/heads/main` };
  });
  t.refused(/^Blocked: #8 doesn't contain the latest main\./m);
});

test('merge: S is unchanged behind main, with its path-selected record', () => {
  const t = setup(); // PR 7 was cut before main moved
  assert.equal(t.run('check', '--record', '7').code, 0);
  const r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.state().prs[7].state, 'MERGED');
});

test('M tier: a new non-merge commit after the approval needs a new verdict', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].comments = [{ body: `REVIEW VERDICT: APPROVE @ ${t.shaA}\n[reviewer #108]`, createdAt: new Date(Date.now() - 20 * 60000).toISOString() }];
  });
  // A non-merge commit after the approval: the gate names what it touched, so the re-review stays scoped.
  t.g('checkout', '-q', '8-feature');
  writeFileSync(join(t.work, 'src', 'c.js'), 'more\n');
  t.g('add', '.');
  t.g('commit', '-qm', 'more');
  t.g('push', '-q', '-f', 'origin', 'HEAD:refs/pull/8/head');
  t.setState((s) => {
    s.prs[8].headRefOid = t.g('rev-parse', 'HEAD');
  });
  let r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /✗ reviewer approves the head — APPROVE @ \w+ \(new commits since, touching src\/c\.js: re-review those\); reviewer last posted 20m ago: resume it/);

  t.setState((s) => {
    s.prs[8].comments[0].createdAt = new Date(Date.now() - 3 * 3600000).toISOString();
  });
  r = t.run('gate', '8');
  assert.match(r.out, /reviewer last posted 3h ago: launch a fresh one with the TEST PLAN link/);
});

test('gate --fix raises the tier; TODOs and missing labels fail', () => {
  const t = setup();
  let r = t.run('gate', '9');
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ tier label — missing; needs tier:m \(src\/b\.js \(M path\)\)/);
  assert.match(r.out, /✗ TODOs have an issue number — src\/b\.js:2/);
  r = t.run('gate', '9', '--fix');
  assert.ok(t.calls().includes('pr edit 9 --add-label tier:m'));
  assert.deepEqual(t.state().prs[9].labels, ['tier:m']);
});

test('batch --create groups small issues by area; skips M-tier and batched ones', () => {
  const t = setup();
  const r = t.run('batch', '--create');
  assert.equal(r.code, 0, r.out);
  const s = t.state();
  const batch = Object.values(s.issues).find((i) => i.title.startsWith('Maintenance: web'));
  assert.ok(batch, r.out);
  assert.deepEqual(batch.labels, ['tier:s', 'area:web', 'maintenance', 'status:ready']);
  assert.match(batch.body, /- \[ \] #20 [\s\S]*#21[\s\S]*#22/);
  assert.ok(!batch.body.includes('#23'));
  // The brief's Owned paths line is the bold label launch reads, so the batch's builder can start.
  assert.match(batch.body, /^\*\*Owned paths:\*\* the files each item names/m);
  const launch = t.run('launch', String(batch.number), '--role', 'builder', '--check');
  assert.equal(launch.code, 0, launch.out);
  for (const n of [20, 21, 22]) {
    assert.ok(s.issues[n].labels.includes('batched'));
    assert.match(s.issues[n].comments[0].body, new RegExp(`Batched into #${batch.number}`));
  }
  assert.ok(!s.issues[23].labels.includes('batched'));
});

test('labels --apply creates only the missing labels', () => {
  const t = setup();
  const r = t.run('labels', '--apply');
  assert.equal(r.code, 0, r.out);
  const created = t.calls().filter((c) => c.startsWith('label create'));
  assert.ok(!created.some((c) => c.startsWith('label create bug ') || c.startsWith('label create tier:s ')));
  assert.ok(created.some((c) => c.startsWith('label create tier:h ')));
  assert.ok(created.some((c) => c.startsWith('label create area:web ')));
});

test('focus lists the files that need a deep read', () => {
  const t = setup();
  t.setState((s) => {
    s.files[8].push({ filename: 'core/calc.js', status: 'modified', additions: 3, deletions: 1 });
  });
  const r = t.run('focus', '8');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /the change alone needs tier:h/);
  assert.match(r.out, /- core\/calc\.js \(4 lines; systemic path\)/);
  assert.match(r.out, /Skim \(1 files/);
  assert.ok(existsSync(t.work));
});

test('init vendors the CLI without tests and keeps it out of the repo tooling, idempotently', () => {
  const repo = tempDir('melon-init-');
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.prettierignore'), 'dist/'); // no trailing newline
  writeFileSync(join(repo, '.eslintignore'), 'build/\n');
  writeFileSync(join(repo, 'eslint.config.js'), 'export default [{ ignores: ["dist/**"] }];\n');
  const init = () => spawnSync(process.execPath, [CLI, 'init', repo], { encoding: 'utf8' });

  let r = init();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(repo, 'tools/melon/melon.mjs')));
  assert.ok(!existsSync(join(repo, 'tools/melon/test')), 'tests are not vendored');
  assert.match(readFileSync(join(repo, 'tools/melon/VERSION'), 'utf8'), /^\d+\.\d+\.\d+\n$/);
  assert.equal(readFileSync(join(repo, '.prettierignore'), 'utf8'), 'dist/\ntools/melon/\n');
  assert.equal(readFileSync(join(repo, '.eslintignore'), 'utf8'), 'build/\ntools/melon/\n');
  assert.equal(readFileSync(join(repo, '.gitignore'), 'utf8'), '.melon/\n');
  assert.match(r.stdout, /add 'tools\/melon\/\*\*' to the `ignores` array in eslint\.config\.js/);

  r = init();
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(repo, '.prettierignore'), 'utf8'), 'dist/\ntools/melon/\n', 'nothing added twice');
  assert.equal(readFileSync(join(repo, '.gitignore'), 'utf8'), '.melon/\n');
  assert.match(r.stdout, /melon\.config\.json exists; left as is/);

  writeFileSync(join(repo, 'eslint.config.js'), 'export default [{ ignores: ["dist/**", "tools/melon/**"] }];\n');
  assert.doesNotMatch(init().stdout, /ESLint flat config/);

  const plain = tempDir('melon-init-plain-');
  execFileSync('git', ['init', '-q', plain]);
  assert.equal(spawnSync(process.execPath, [CLI, 'init', plain], { encoding: 'utf8' }).status, 0);
  assert.ok(!existsSync(join(plain, '.prettierignore')), 'no Prettier, no .prettierignore');
});

test('status: ready vs waiting on dependencies, unlocks, record issues left out', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'CLOSED'; // otherwise #107 and #109 count as already in a PR
    s.prs[9].state = 'CLOSED';
    s.issues[302].body = '1. #109: first';
  });
  const r = t.run('status', '--no-slots');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /## Ready to start \(dependencies closed\), in direction order \(1\)\n- #109 Issue 109 \[tier:m\] · unlocks #107/);
  assert.match(r.out, /## Waiting on dependencies \(1\)\n- #107 Issue 107 \[tier:s\] · waits on #109/);
  assert.doesNotMatch(r.out, /#30[012] /, 'record issues are not work');
});

test('records --check finds each record, and a missing one fails', () => {
  const t = setup();
  let r = t.run('records', '--check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\| decisionLog \| GitHub issue labelled `decisions` ✓ #300 \|/);
  assert.match(r.out, /\| dailyLog \| GitHub issue labelled `daily-log` \(one per day\) · created on the first merge \|/);
  t.setState((s) => {
    s.issues[302].state = 'CLOSED';
  });
  r = t.run('records', '--check');
  assert.equal(r.code, 1);
  assert.match(r.out, /\| direction \| GitHub issue labelled `direction` ✗ missing \|/);
});

test('gate warns about a conflict with another open PR; parked PRs are skipped', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[10].labels = ['tier:s'];
  });
  let r = t.run('gate', '7');
  assert.match(r.out, /! no conflict with other open PRs — conflicts with #10 \(src\/a\.js\)/);
  t.setState((s) => {
    s.prs[10].labels = ['tier:s', 'parked'];
  });
  r = t.run('gate', '7');
  assert.doesNotMatch(r.out, /conflicts with #10/);
});

test('merge writes the daily log where records.dailyLog says', () => {
  const t = setup();
  const cfgPath = join(t.work, 'melon.config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.records = { dailyLog: { label: 'merge-log', titlePrefix: 'Merges ' } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  t.g('commit', '-qam', 'config');
  t.g('push', '-q', '-f', 'origin', 'HEAD:refs/pull/7/head');
  t.setState((s) => {
    s.prs[7].headRefOid = t.g('rev-parse', 'HEAD');
  });
  assert.equal(t.run('check', '--record', '7').code, 0);
  const r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  const log = Object.values(t.state().issues).find((i) => i.labels.includes('merge-log'));
  assert.match(log.title, /^Merges \d{4}-\d{2}-\d{2}$/);
});

test('decisions graduate: gate holds the PR to its open entries; merge removes them', () => {
  const t = setup();
  const log = '| # | Decision | Basis | Argued in | Graduates to | For |\n|---|---|---|---|---|---|\n| D1 | b is a feature | AC1 | #108 | a test | #108 |\n| D2 | other work | AC2 | #40 | a test | #41 |\n';
  const merge = (body) =>
    t.setState((s) => {
      s.issues[300].body = log;
      s.prs[8].body = `${s.prs[8].body}\n## Decisions\n${body}\n`;
    });

  merge('');
  let r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /✗ decisions graduate — D1 open in the decision log \(#300\) for this work/);

  t.setState((s) => {
    s.prs[8].body = s.prs[8].body.replace('## Decisions\n', '## Decisions\n- D1 → `src/b.js:5`\n');
  });
  r = t.run('gate', '8');
  assert.match(r.out, /✗ decisions graduate — D1 → src\/b\.js:5 is past the end \(1 lines\)/);

  t.setState((s) => {
    s.prs[8].body = s.prs[8].body.replace('src/b.js:5', 'src/b.js:1');
  });
  r = t.run('gate', '8');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /✓ decisions graduate — D1/);

  t.setState((s) => {
    s.prs[8].isDraft = false;
    s.prs[8].statusCheckRollup = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  });
  r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Decision log #300: D1 graduated and removed\./);
  const body = t.state().issues[300].body;
  assert.doesNotMatch(body, /\| D1 \|/);
  assert.match(body, /\| D2 \| other work/);
});

test('gate: a graduation naming a file the PR lacks fails', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].body += '\n## Decisions\n- D4 → src/nope.test.js:3\n- D5 → nothing: the type makes it obvious\n';
  });
  const r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /✗ decisions graduate — D4 → src\/nope\.test\.js isn't in the PR$/m);
});

test('escapes: merge tags the fix in the daily log; the report counts escapes per tier', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].state = 'MERGED';
    s.prs[8].mergedAt = new Date().toISOString();
    s.issues[107].body = 'Totals off by one.\nCaused by: #8';
  });
  assert.equal(t.run('check', '--record', '7').code, 0);
  let r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  const log = Object.values(t.state().issues).find((i) => i.labels.includes('daily-log'));
  assert.match(log.comments[0].body, /^- #7 .* \(x\) · fixes an escape from #8 \(tier:m\)/);

  r = t.run('escapes');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\| — \| 0 \| 0 \|/); // merged today: not settled yet
  r = t.run('escapes', '--settle', '0');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\| s \| 1 \| 0 \| 0% \| — \|/);
  assert.match(r.out, /\| m \| 1 \| 1 \| 100% \| #8 → #107 \|/);
  assert.equal(t.run('escapes', '--since', 'yesterday').code, 2);
  assert.equal(t.run('escapes', '--settle', 'soon').code, 2);
});

test('gate requires the change questions by tier, and blank answers fail', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].body = s.prs[8].body.replace('**Patterns:** follows the list pattern', '**Patterns:** <!-- todo -->');
    s.prs[7].body = s.prs[7].body.replace(/\*\*Patterns:\*\*[^\n]*\n\*\*Long term:\*\*[^\n]*\n/, '');
  });
  const m = t.run('gate', '8');
  assert.match(m.out, /✗ change questions answered — blank or missing for tier:m: Patterns/);
  const s = t.run('gate', '7');
  assert.match(s.out, /✓ change questions answered/, 'S needs only Idea and System');
});

test('status shows each open PR\'s System line', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].body = s.prs[8].body.replace('**System:** none', '**System:** new cache table read by the API and the worker');
  });
  const r = t.run('status', '--no-slots');
  assert.match(r.out, /- #8 PR 8 \[tier:m, draft\] → #108\n {4}system: new cache table read by the API and the worker/);
});

test('gate: a graduation may name a test, which must exist at the head', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].body += '\n## Decisions\n- D6 → src/b.js › "feature"\n- D7 → src/b.js › "no such test"\n';
  });
  const r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /decisions graduate — D7 → src\/b\.js has no test named "no such test"$/m);
  assert.doesNotMatch(r.out, /D6 →/);
});

test('gate (H): PLAN AGREED posted before the TEST PLAN does not count', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[8].labels = ['tier:h'];
    s.issues[108].comments = [
      { body: 'PLAN AGREED\n[builder #108]', createdAt: '1' },
      { body: 'TEST PLAN for #108\n- T1 · it works · unit · AC1', createdAt: '2' },
    ];
  });
  const r = t.run('gate', '8');
  assert.match(r.out, /✗ test plan agreed — PLAN AGREED \(builder, or the orchestrator when it settles\) after the TEST PLAN/);
});

test('gate: owner-review blocks only when gate.ownerReviewBlocks is on', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].labels.push('owner-review');
  });
  assert.doesNotMatch(t.run('gate', '7').out, /owner-review/);
  const cfg = JSON.parse(readFileSync(join(t.work, 'melon.config.json'), 'utf8'));
  writeFileSync(join(t.work, 'melon.config.json'), JSON.stringify({ ...cfg, gate: { ownerReviewBlocks: true } }));
  assert.match(t.run('gate', '7').out, /✗ no owner-review label/);
});

test('status orders ready work by the direction record and lists unplaced items apart', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'CLOSED';
    s.prs[9].state = 'CLOSED';
    s.issues[107].body = '';
    s.issues[120] = { ...s.issues[109], number: 120, title: 'Issue 120' };
    s.issues[121] = { ...s.issues[109], number: 121, title: 'Issue 121' };
    s.issues[302].body = '## Why this order\n1. #120: first\n2. #109\n<!-- #121 only in a comment -->';
  });
  let r = t.run('status', '--no-slots');
  assert.match(r.out, /in direction order \(2\)\n- #120 Issue 120 .*\n- #109 Issue 109 /);
  assert.match(r.out, /## Ready, not in direction yet \(place each, or say why it waits\) \(2\)\n- #107 .*\n- #121 /);

  t.setState((s) => {
    s.issues[302].labels = [];
  });
  r = t.run('status', '--no-slots');
  assert.match(r.out, /direction record not found, so unordered\) \(4\)/);
});

test('decision add numbers past graduated entries, keeps other rows, and the gate sees it', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[300].body = '| # | Decision | Basis | Argued in | Graduates to | For |\n|---|---|---|---|---|---|\n| D4 | other | AC | #40 | a test | #41 |\n\n<!-- melon:next-decision D6 -->';
  });
  let r = t.run('decision', 'add', '--for', '#108', '--text', 'b is a feature', '--basis', 'AC1', '--graduates', 'a test');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /D6 added to the decision log \(#300\)/);
  const body = t.state().issues[300].body;
  assert.match(body, /\| D4 \| other .*\n\| D6 \| b is a feature \| AC1 \|  \| a test \| #108 \|/);
  assert.match(body, /<!-- melon:next-decision D7 -->/);

  r = t.run('gate', '8');
  assert.match(r.out, /✗ decisions graduate — D6 open in the decision log \(#300\) for this work/);

  r = t.run('decision', 'add', '--text', 'no work item');
  assert.equal(r.code, 2);
});

test('decision add retries when another writer replaces the log, and keeps their row', () => {
  const t = setup();
  const head = '| # | Decision | Basis | Argued in | Graduates to | For |\n|---|---|---|---|---|---|\n| D4 | other | AC | #40 | a test | #41 |\n';
  t.setState((s) => {
    s.issues[300].body = head;
    s.raceOnEdit = { 300: `${head}| D5 | theirs | AC | #42 | a test | #43 |\n` };
  });
  const r = t.run('decision', 'add', '--for', '#108', '--text', 'mine');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /D6 added/);
  const body = t.state().issues[300].body;
  assert.match(body, /\| D5 \| theirs .*\n\| D6 \| mine /);
});

test('merge removes graduated decisions from a fresh read and checks they are gone', () => {
  const t = setup();
  const log = '| # | Decision | Basis | Argued in | Graduates to | For |\n|---|---|---|---|---|---|\n| D1 | b is a feature | AC1 | #108 | a test | #108 |\n';
  t.setState((s) => {
    s.issues[300].body = log;
    s.prs[8].body = `${s.prs[8].body}\n## Decisions\n- D1 → \`src/b.js:1\`\n`;
    s.prs[8].isDraft = false;
    s.prs[8].statusCheckRollup = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    // Someone adds D2 between merge's read and its write: the first removal is replaced.
    s.raceOnEdit = { 300: `${log}| D2 | added meanwhile | AC | #50 | a test | #51 |\n` };
  });
  const r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /D1 graduated and removed/);
  const body = t.state().issues[300].body;
  assert.doesNotMatch(body, /\| D1 \|/);
  assert.match(body, /\| D2 \| added meanwhile/);
});

test('direction place puts an item in the order, and status follows it', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'CLOSED';
    s.prs[9].state = 'CLOSED';
    s.issues[107].body = '';
    s.issues[302].body = '## Why this order\n1. #109: first\n\n## What would change the plan\n- If #107 slips, nothing';
  });
  let r = t.run('status', '--no-slots');
  assert.match(r.out, /## Ready, not in direction yet .*\n- #107 /, 'a mention outside the order section does not place it');

  r = t.run('direction', 'place', '#107', '--after', '#109', '--why', 'users asked');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().issues[302].body, /1\. #109: first\n2\. #107: users asked\n/);
  r = t.run('status', '--no-slots');
  assert.match(r.out, /in direction order \(2\)\n- #109 .*\n- #107 /);

  r = t.run('direction', 'place', '#107', '--why', 'again');
  assert.equal(r.code, 1);
  assert.match(r.out, /already in the direction order/);
});

test('gate (M): a TEST PLAN is enough; the builder does not have to agree it', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[108].comments = [{ body: 'TEST PLAN for #108\n- T1 · it works · unit · AC1', createdAt: '1' }];
  });
  let r = t.run('gate', '8');
  assert.match(r.out, /✓ test plan posted/);
  assert.doesNotMatch(r.out, /test plan agreed/);

  t.setState((s) => {
    s.issues[108].comments = [];
  });
  r = t.run('gate', '8');
  assert.match(r.out, /✗ test plan posted/);
});

/** Commits a config change to PR 7's head, so later commands run with it. */
function withConfig(t, edit) {
  const cfgPath = join(t.work, 'melon.config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  edit(cfg);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  t.g('commit', '-qam', 'config');
  t.g('push', '-q', '-f', 'origin', 'HEAD:refs/pull/7/head');
  t.setState((s) => {
    s.prs[7].headRefOid = t.g('rev-parse', 'HEAD');
  });
}

test('merge: re-run on an already-merged PR finishes logging and graduation, once', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'MERGED'; // an earlier run merged, then stopped before the log
  });
  let r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /already merged; finishing/);
  assert.ok(!t.calls().some((c) => c.startsWith('pr merge')), 'no second merge');
  const log = () => Object.values(t.state().issues).find((i) => i.labels.includes('daily-log'));
  assert.equal(log().comments.length, 1);
  assert.match(log().comments[0].body, /^- #7 /);

  r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Already logged on #\d+/);
  assert.equal(log().comments.length, 1, 'logged once');
});

test('check: a check whose needs probe fails is "not run", recorded as such, and S then gets CI', () => {
  const t = setup();
  withConfig(t, (cfg) => {
    cfg.checks = [
      { name: 'unit', run: 'echo unit ok' },
      { name: 'e2e', run: 'echo e2e ok', needs: 'exit 1' },
    ];
  });
  let r = t.run('check', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /– e2e not run: `exit 1` fails here/);
  assert.match(r.out, /melon check: INCOMPLETE \(1 passed; not run here: e2e\)\n?$/);
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: PASS @ \w+ \(changed: unit; not run: e2e\)/);

  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /! every check ran locally — not run: e2e; melon merge runs CI for this PR/);
  // CI is now required, so the S PR must contain main like an M one.
  r = t.run('merge', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /doesn't contain the latest main/);
});

test('check: the last line is the result, pass or fail', () => {
  const t = setup();
  let r = t.run('check');
  assert.match(r.out, /melon check: PASS \(1 run\)\n?$/);
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'echo boom; exit 1' }];
  });
  r = t.run('check');
  assert.equal(r.code, 1);
  assert.match(r.out, /melon check: FAIL \(unit\)\n?$/);
});

test('gate: a docs-only S PR needs no change-question lines', () => {
  const t = setup();
  t.setState((s) => {
    s.files[7] = [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n x\n+y' }];
    s.prs[7].body = 'Closes #107\n\n**Plan:** p\n\n**State:** ready\n\n## Impact\nDocs wording.\n';
  });
  let r = t.run('gate', '7');
  assert.match(r.out, /✓ change questions answered — docs only: none needed/);
  t.setState((s) => {
    s.files[7][0].filename = 'src/a.js';
  });
  r = t.run('gate', '7');
  assert.match(r.out, /✗ change questions answered — blank or missing for tier:s: Idea, System/);
});

test('ledger: when no session matches, it says the cost is unknown instead of printing zeros', () => {
  const t = setup();
  const projects = join(t.work, '..', 'projects');
  mkdirSync(projects);
  for (const args of [['7'], ['--since', '2026-01-01']]) {
    const r = t.run('ledger', ...args, '--projects', projects);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^Found no session .*\. The cost is unknown, not zero \(transcripts in \S+projects\)\.\n$/);
  }
  assert.match(t.run('ledger', '7', '--line', '--projects', projects).out, /^no transcripts found, 0 rounds/);
});

test('ledger, context: an agent whose repo is unclear is named, not passed over', () => {
  const t = setup();
  const projects = join(t.work, '..', 'projects');
  mkdirSync(join(projects, '-x', 's', 'subagents'), { recursive: true });
  const file = join(projects, '-x', 's', 'subagents', 'agent-1');
  writeFileSync(`${file}.jsonl`, JSON.stringify({ type: 'assistant', cwd: '/', timestamp: '2026-03-01T00:00Z', message: { id: 'a', usage: { input_tokens: 5 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'cd "$DIR" && npm test' } }] } }));
  writeFileSync(`${file}.meta.json`, JSON.stringify({ description: 'builder #107' }));
  let r = t.run('ledger', '7', '--projects', projects);
  assert.match(r.out, /! not counted: builder #107 \(1 calls, nothing says in which repo\)/);
  assert.match(r.out, /1 transcript\(s\) don't say which repo they worked on\. The cost is unknown/);
  assert.match(t.run('ledger', '7', '--line', '--projects', projects).out, /! not counted: builder #107/);
  r = t.run('ledger', '--since', '2026-01-01', '--projects', projects);
  assert.match(r.out, /1 transcript\(s\) don't say which repo/);
  assert.match(t.run('context', '107', '--projects', projects).out, /No transcript found for #107, but one whose repo is unclear/);
});

test('context: the latest agent on an issue, and exit 1 over the limit', () => {
  const t = setup();
  const projects = join(t.work, '..', 'projects');
  // git (and Claude Code's cwd) give the resolved path: /private/var/… on macOS, not /var/…
  const dir = join(projects, encodeProjectDir(realpathSync(t.work)), 's1', 'subagents');
  mkdirSync(dir, { recursive: true });
  const call = (id, read) => JSON.stringify({ type: 'assistant', gitBranch: '108-x', timestamp: `2026-01-01T00:00:0${id}Z`, message: { id: `m${id}`, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 1 } } });
  writeFileSync(join(dir, 'agent-a.jsonl'), [call(1, 5000), call(2, 9000)].join('\n'));
  writeFileSync(join(dir, 'agent-a.meta.json'), JSON.stringify({ description: 'builder #108' }));
  let r = t.run('context', '108', '--projects', projects, '--limit', '100000');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^builder #108: 9k context now \(peak 9k, 2 calls\)\n?$/);
  r = t.run('context', '108', '--projects', projects, '--limit', '5000');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /over 5k: hand back at this milestone/);
});

test('context --transcript: one transcript file, no issue; --quiet is silent under the limit; the limit comes from config', () => {
  const t = setup();
  const file = join(t.work, '..', 'agent-x.jsonl');
  const call = (id, read) => JSON.stringify({ type: 'assistant', message: { id: `m${id}`, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 1 } } });
  writeFileSync(file, [call(1, 5000), call(2, 9000)].join('\n'));
  let r = t.run('context', '--transcript', file);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, 'context: 9k context now (peak 9k, 2 calls)\n');
  r = t.run('context', '--transcript', file, '--quiet');
  assert.deepEqual(r, { code: 0, out: '' });
  // context.limit from the repo's config; --limit beats it.
  const cfgPath = join(t.work, 'melon.config.json');
  writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(readFileSync(cfgPath, 'utf8')), context: { limit: 5000 } }));
  r = t.run('context', '--transcript', file, '--quiet');
  assert.equal(r.code, 1);
  assert.equal(r.out, 'context: 9k context now (peak 9k, 2 calls) — over 5k: hand back at this milestone (pickup-and-pause playbook, Pause)\n');
  assert.equal(t.run('context', '--transcript', file, '--quiet', '--limit', '10000').code, 0);
  // A limit that isn't a number refuses (exit 2) rather than passing silently.
  for (const bad of [['--limit', '300k'], ['--limit', '0'], ['--limit']]) {
    r = t.run('context', '--transcript', file, '--quiet', ...bad);
    assert.equal(r.code, 2, bad.join(' '));
    assert.match(r.out, /^context UNCHECKED: the limit .* isn't a number of tokens/);
  }
  writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(readFileSync(cfgPath, 'utf8')), context: { limit: '300k' } }));
  r = t.run('context', '108', '--quiet');
  assert.equal(r.code, 2);
  assert.match(r.out, /the limit "300k" isn't a number of tokens: fix context.limit in melon.config.json/);
  writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(readFileSync(cfgPath, 'utf8')), context: { limit: 5000 } }));
  // Missing, unreadable or empty is never a pass.
  r = t.run('context', '--transcript', join(t.work, 'nope.jsonl'), '--quiet');
  assert.equal(r.code, 1);
  assert.match(r.out, /^context UNCHECKED: can't read .*nope\.jsonl \(ENOENT\)\. Not a pass\.\n$/);
  writeFileSync(file, '{"type":"user"}\n');
  r = t.run('context', '--transcript', file);
  assert.equal(r.code, 1);
  assert.match(r.out, /context UNCHECKED: no calls with usage/);
  // Usage: no file, or a file and an issue.
  assert.equal(t.run('context', '--transcript').code, 2);
  assert.equal(t.run('context', '108', '--transcript', file).code, 2);
});

test('context: the default limit is DEFAULTS.context.limit, 320000', async () => {
  const { DEFAULTS } = await import('../lib/config.mjs');
  assert.equal(DEFAULTS.context.limit, 320_000);
  const t = setup();
  const file = join(t.work, '..', 'agent-y.jsonl');
  const call = (read) => JSON.stringify({ type: 'assistant', message: { id: `m${read}`, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 1 } } });
  writeFileSync(file, call(320_000));
  assert.equal(t.run('context', '--transcript', file).code, 0);
  writeFileSync(file, call(320_001));
  assert.equal(t.run('context', '--transcript', file).code, 1);
});

test('status --short: open PRs one line each, building items with no PR, the next 3 ready in direction order', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[107].body = '';
    for (const n of [120, 121, 122, 123]) s.issues[n] = { ...s.issues[109], number: n, title: `Issue ${n}` };
    s.issues[130] = { ...s.issues[109], number: 130, title: 'Issue 130', labels: ['tier:s', 'status:building'] };
    s.issues[302].body = '## Order\n1. #122\n2. #120\n3. #109\n4. #121\n';
    s.prs[8].body += '\n**System:** a long system line that the short form leaves out';
  });
  const r = t.run('status', '--short');
  assert.equal(r.code, 0, r.out);
  assert.equal(
    r.out,
    [
      '## Pull requests (4)',
      '- #7 PR 7 [tier:s, ready] → #107',
      '- #8 PR 8 [tier:m, draft] → #108',
      '- #9 PR 9 [tier:?, ready] → #109',
      '- #10 PR 10 [tier:s, ready, parked] → #110',
      '',
      '## Building, no PR yet (1)',
      '- #130 Issue 130 [tier:s]',
      '',
      '## Next ready (3 of 4, direction order)',
      '- #122 Issue 122 [tier:m]',
      '- #120 Issue 120 [tier:m]',
      '- #121 Issue 121 [tier:m]',
      '',
      'Full board: melon status',
      '',
    ].join('\n'),
  );
});

test('init writes a manifest of git blob ids for the copy, and re-running rewrites it', () => {
  const repo = tempDir('melon-init-manifest-');
  execFileSync('git', ['init', '-q', repo]);
  const init = () => spawnSync(process.execPath, [CLI, 'init', repo, '--to', 'vendor/melon'], { encoding: 'utf8' });
  const manifest = () => JSON.parse(readFileSync(join(repo, 'vendor/melon/melon-manifest.json'), 'utf8'));
  const blob = (rel) => execFileSync('git', ['hash-object', join('vendor/melon', rel)], { cwd: repo, encoding: 'utf8' }).trim();

  assert.equal(init().status, 0);
  let m = manifest();
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.equal(m.files['melon.mjs'], blob('melon.mjs'));
  assert.equal(m.files.VERSION, blob('VERSION'));
  assert.ok(!Object.keys(m.files).some((p) => p.startsWith('test') || p === 'melon-manifest.json'), 'no tests, not itself');

  // A hand edit, then re-running init: the copy is restored and the manifest matches it again.
  writeFileSync(join(repo, 'vendor/melon/melon.mjs'), '// hand edit\n');
  writeFileSync(join(repo, 'vendor/melon/stale.mjs'), '// left over from an older version\n');
  assert.equal(init().status, 0);
  m = manifest();
  assert.equal(m.files['melon.mjs'], blob('melon.mjs'));
  assert.ok(!('stale.mjs' in m.files), 'a file this run did not copy is not listed');
});

// A PR (#11) whose head adds a vendored copy by `melon init --to vendor/melon`, then `edit` runs on
// the branch. The fake gh lists the files from git's numstat, as GitHub would.
function vendoredPr(t, edit = () => {}) {
  t.g('checkout', '-q', 'main');
  t.g('checkout', '-qb', '11-vendor');
  const r = spawnSync(process.execPath, [CLI, 'init', t.work, '--to', 'vendor/melon'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  edit();
  t.g('add', '-A');
  t.g('commit', '-qm', 'vendor melon');
  t.g('push', '-q', 'origin', 'HEAD:refs/pull/11/head');
  const head = t.g('rev-parse', 'HEAD');
  const files = t
    .g('diff', '--numstat', 'main', 'HEAD')
    .split('\n')
    .map((l) => l.split('\t'))
    .map(([a, d, filename]) => ({ filename, status: 'added', additions: Number(a), deletions: Number(d), patch: '' }));
  t.setState((s) => {
    s.prs[11] = { ...s.prs[7], number: 11, labels: ['tier:s'], headRefName: '11-vendor', headRefOid: head };
    s.files[11] = files;
  });
  return files;
}

test('gate: a vendored copy that matches its manifest does not count toward sMaxChurn', () => {
  const t = setup();
  const files = vendoredPr(t);
  // Every changed line of the copy except docs, which churnIgnore already leaves out.
  const n = files.filter((f) => !f.filename.endsWith('.md')).reduce((sum, f) => sum + f.additions + f.deletions, 0);
  assert.ok(n > 50);
  const r = t.run('gate', '11');
  assert.match(r.out, /✓ tier label — tier:s\n/);
  assert.match(r.out, new RegExp(`✓ vendored copy — vendor/melon/ matches its manifest: ${n} lines not counted`));
});

test('gate: a repo that lists the vendored copy on its M list still gets M for a refresh', () => {
  const t = setup();
  const cfg = JSON.parse(readFileSync(join(t.work, 'melon.config.json'), 'utf8'));
  vendoredPr(t, () => writeFileSync(join(t.work, 'melon.config.json'), JSON.stringify({ ...cfg, tiers: { ...cfg.tiers, m: ['vendor/**'] } })));
  t.g('checkout', '-q', '11-vendor'); // the gate reads the config from the working tree
  const r = t.run('gate', '11');
  assert.match(r.out, /✗ tier label — tier:s is below tier:m \(vendor\/melon\/VERSION \(M path\)/);
  assert.doesNotMatch(r.out, /changed lines of code/);
});

test('gate: a malformed manifest, or one naming paths outside its copy, hides nothing', () => {
  const t = setup();
  const aBlob = t.g('rev-parse', 'main:src/a.js');
  vendoredPr(t, () => {
    writeFileSync(join(t.work, 'src', 'a.js'), `${'// x\n'.repeat(55)}`);
    const m = JSON.parse(readFileSync(join(t.work, 'vendor/melon/melon-manifest.json'), 'utf8'));
    m.files['../../src/a.js'] = aBlob;
    m.files['/src/a.js'] = aBlob;
    writeFileSync(join(t.work, 'vendor/melon/melon-manifest.json'), JSON.stringify(m));
  });
  let r = t.run('gate', '11');
  assert.match(r.out, /tier:s is below tier:m \(56 changed lines of code/, 'src/a.js counts (55 added, 1 deleted)');
  assert.match(r.out, /✓ vendored copy — vendor\/melon\/ matches its manifest/);

  t.g('checkout', '-q', '11-vendor');
  writeFileSync(join(t.work, 'vendor/melon/melon-manifest.json'), '{ not json');
  t.g('commit', '-qam', 'break the manifest');
  t.g('push', '-q', '-f', 'origin', 'HEAD:refs/pull/11/head');
  const head = t.g('rev-parse', 'HEAD');
  t.setState((s) => {
    s.prs[11].headRefOid = head;
  });
  r = t.run('gate', '11');
  assert.match(r.out, /✗ tier label — tier:s is below tier:m \(\d{3,} changed lines of code/);
  assert.doesNotMatch(r.out, /vendored copy/);
});

test('gate: a hand-edited file in the vendored copy counts in full', () => {
  const t = setup();
  const added = Array.from({ length: 60 }, (_, i) => `// local line ${i}`).join('\n');
  vendoredPr(t, () => appendFileSync(join(t.work, 'vendor/melon/commands/gate.mjs'), `${added}\n`));
  const r = t.run('gate', '11');
  // The copy is new in this PR, so the edited file's every line counts, not only the 60.
  const lines = readFileSync(join(t.work, 'vendor/melon/commands/gate.mjs'), 'utf8').split('\n').length - 1;
  assert.match(r.out, new RegExp(`✗ tier label — tier:s is below tier:m \\(${lines} changed lines of code \\(S allows 50\\)\\)`));
  assert.match(r.out, /! vendored copy — vendor\/melon\/: \d{3,} lines match its manifest and are not counted; differ from it and count: commands\/gate\.mjs/);
});

test('gate: a file added to the vendored copy, outside its manifest, counts', () => {
  const t = setup();
  vendoredPr(t, () => writeFileSync(join(t.work, 'vendor/melon/local.mjs'), `${'// x\n'.repeat(55)}`));
  const r = t.run('gate', '11');
  assert.match(r.out, /tier:s is below tier:m \(55 changed lines of code/);
  assert.match(r.out, /differ from it and count: local\.mjs/);
});

test('gate: a vendored copy without a manifest counts as before', () => {
  const t = setup();
  vendoredPr(t, () => rmSync(join(t.work, 'vendor/melon/melon-manifest.json')));
  const r = t.run('gate', '11');
  assert.match(r.out, /✗ tier label — tier:s is below tier:m \(\d{3,} changed lines of code/);
  assert.doesNotMatch(r.out, /vendored copy/);
});

// The machine-wide check lock lives in the user's home; setup() points MELON_LOCK_DIR at the test's own dir.
const { userInfo } = await import('node:os');
const { bootId, lockPath } = await import('../commands/check.mjs');
const checkLock = (t) => join(dirname(t.work), 'check.lock');
const lockEnv = (t) => ({ ...process.env, MELON_LOCK_DIR: dirname(t.work) });
const waitFor = async (cond) => {
  const until = Date.now() + 10_000;
  while (!cond()) {
    assert.ok(Date.now() < until, 'timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('check: a second check, from a session with another TMPDIR, waits for the lock, says who holds it, then runs', async () => {
  const { spawn } = await import('node:child_process');
  const t = setup();
  const order = join(dirname(t.work), 'order');
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: `echo s >> ${order}; sleep 1; echo e >> ${order}` }];
  });
  // Each session has its own temp dir; they still share the lock.
  const start = (session) => {
    const own = join(dirname(t.work), session);
    mkdirSync(own);
    const p = spawn(process.execPath, [CLI, 'check'], { cwd: t.work, env: { ...lockEnv(t), TMPDIR: own } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    return { p, done: new Promise((res) => p.on('exit', (code) => res({ code, out }))) };
  };
  const first = start('one');
  await waitFor(() => existsSync(checkLock(t)));
  const second = await start('two').done;
  assert.equal((await first.done).code, 0);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, new RegExp(`waiting for melon check in ${realpathSync(t.work)} \\(pid ${first.p.pid}, since `));
  assert.equal(readFileSync(order, 'utf8'), 's\ne\ns\ne\n', 'the runs did not overlap');
  assert.equal(existsSync(checkLock(t)), false, 'released');
});

test('check: a lock left by a dead process is taken over', () => {
  const t = setup();
  const dead = spawnSync('true').pid;
  writeFileSync(checkLock(t), JSON.stringify({ pid: dead, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z' }));
  const r = t.run('check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`took over the melon check lock of pid ${dead} \\(/elsewhere\\), which is gone`));
  assert.equal(existsSync(checkLock(t)), false);
});

test('check: a lock from before the machine restarted is taken over, whatever runs under its pid now', { skip: bootId() ? false : 'no boot id here' }, () => {
  const t = setup();
  writeFileSync(checkLock(t), JSON.stringify({ pid: process.pid, repo: '/elsewhere', started: new Date().toISOString(), boot: 'an-earlier-boot' }));
  const r = t.run('check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`took over the melon check lock of pid ${process.pid} \\(/elsewhere\\), from before the machine restarted`));
  assert.equal(existsSync(checkLock(t)), false);
});

test('check: a lock file that names no holder is named and taken over', () => {
  const t = setup();
  for (const content of ['', '{"pid":', 'null']) {
    writeFileSync(checkLock(t), content);
    const r = t.run('check');
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(`took over the melon check lock ${checkLock(t)}, which names no holder`), r.out);
    assert.equal(existsSync(checkLock(t)), false);
  }
});

/** Starts `melon check` without waiting for it: its output so far, and its end. */
async function startCheck(t) {
  const { spawn } = await import('node:child_process');
  const c = { out: '' };
  const p = spawn(process.execPath, [CLI, 'check'], { cwd: t.work, env: lockEnv(t) });
  p.stdout.on('data', (d) => (c.out += d));
  c.done = new Promise((res) => p.on('exit', res));
  return c;
}

test('check: of several waiters on one dead holder, one at a time gets the lock', async () => {
  const t = setup();
  const [inside, overlap] = ['inside', 'overlap'].map((f) => join(dirname(t.work), f));
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: `mkdir ${inside} || echo x >> ${overlap}; sleep 0.15; rmdir ${inside}; true` }];
  });
  // The fault is a race: without the guard, about three rounds in four overlap.
  for (let round = 0; round < 4; round++) {
    writeFileSync(checkLock(t), JSON.stringify({ pid: spawnSync('true').pid, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z' }));
    const waiters = await Promise.all(Array.from({ length: 6 }, () => startCheck(t)));
    for (const w of waiters) assert.equal(await w.done, 0, w.out);
    assert.equal(existsSync(overlap), false, `round ${round}: two checks ran at once`);
    assert.equal(waiters.filter((w) => w.out.includes('took over')).length, 1);
  }
  assert.deepEqual(readdirSync(dirname(t.work)).filter((f) => f.startsWith('check.lock')), []);
});

test('check: a take-over cut short is named and waited for, not guessed at', async () => {
  const t = setup();
  writeFileSync(checkLock(t), JSON.stringify({ pid: spawnSync('true').pid, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z' }));
  const guard = `${checkLock(t)}.takeover`;
  writeFileSync(guard, '');
  const c = await startCheck(t);
  await waitFor(() => c.out.includes(`Delete ${guard} to continue; it's safe when every running melon check is showing this message`));
  assert.equal(existsSync(guard), true);
  rmSync(guard);
  assert.equal(await c.done, 0, c.out);
  assert.match(c.out, /took over .* which is gone/);
});

test("check: the lock is in the user's home by default, whatever TMPDIR and HOME say", () => {
  const { MELON_LOCK_DIR, TMPDIR, HOME } = process.env;
  try {
    delete process.env.MELON_LOCK_DIR;
    process.env.TMPDIR = '/session/tmp';
    process.env.HOME = '/session/home';
    assert.equal(lockPath(), join(userInfo().homedir, '.melon', 'check.lock'));
  } finally {
    for (const [k, v] of Object.entries({ MELON_LOCK_DIR, TMPDIR, HOME })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('check: a lock folder that cannot be written is said, and the checks still run', () => {
  const t = setup();
  const file = join(dirname(t.work), 'a-file');
  writeFileSync(file, '');
  const r = spawnSync(process.execPath, [CLI, 'check'], { cwd: t.work, env: { ...lockEnv(t), MELON_LOCK_DIR: join(file, 'locks') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^! no lock: can't write \S+check\.lock \(ENOTDIR\); this check may overlap with others/);
  assert.match(r.stdout, /melon check: PASS \(1 run\)\n$/);
});

test('check: the lock is released on failure and on interrupt; --no-lock skips it', async () => {
  const { spawn } = await import('node:child_process');
  const t = setup();
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'exit 1' }];
  });
  assert.equal(t.run('check').code, 1);
  assert.equal(existsSync(checkLock(t)), false, 'released on failure');

  // The check is one process (exec) that marks it started, then waits. Once the mark exists the
  // lock is held and the process the interrupt must stop is running, so the signal can't land in
  // setup. A shell that ran `touch` first could take the signal between commands, carry on (a
  // child exited normally) and start the wait after it.
  const started = join(dirname(t.work), 'started');
  const waiter = `require('fs').writeFileSync(process.argv[1], ''); setTimeout(() => {}, 20000)`;
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: `exec "${process.execPath}" -e "${waiter}" "${started}"` }];
  });
  // Ctrl-C signals the whole process group, the check included.
  const p = spawn(process.execPath, [CLI, 'check'], { cwd: t.work, env: lockEnv(t), detached: true });
  const done = new Promise((res) => p.on('exit', res));
  await waitFor(() => existsSync(started));
  const at = Date.now();
  process.kill(-p.pid, 'SIGINT');
  await done;
  assert.ok(Date.now() - at < 5000, 'stopped at the interrupt');
  assert.equal(existsSync(checkLock(t)), false, 'released on interrupt');

  writeFileSync(checkLock(t), JSON.stringify({ pid: process.pid, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z' }));
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'echo ok' }];
  });
  assert.equal(t.run('check', '--no-lock').code, 0);
});

for (const [signal, code] of [['SIGINT', 130], ['SIGHUP', 129]]) test(`check: ${signal} while waiting for the lock leaves the holder's lock and no temp file`, async () => {
  const { spawn } = await import('node:child_process');
  const t = setup();
  // From this boot, and older by the clock than the machine's start: a clock set forward looks like that.
  const held = JSON.stringify({ pid: process.pid, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z', boot: bootId() });
  writeFileSync(checkLock(t), held);
  const p = spawn(process.execPath, [CLI, 'check'], { cwd: t.work, env: lockEnv(t) });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const done = new Promise((res) => p.on('exit', (code, signal) => res({ code, signal })));
  await waitFor(() => out.includes('waiting for melon check in /elsewhere'));
  p.kill(signal);
  assert.deepEqual(await done, { code, signal: null }, 'exited through the handler');
  assert.equal(readFileSync(checkLock(t), 'utf8'), held, "the holder's lock is untouched");
  assert.equal(existsSync(`${checkLock(t)}.${p.pid}`), false, 'no temp file left');
});

test('check: the record carries the 1-minute load average, and gate still reads it', () => {
  const t = setup();
  const r = t.run('check', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[7].comments.at(-1).body, new RegExp(`^MELON CHECK: PASS @ ${t.sha7} \\(changed: unit\\) load \\d+\\.\\d\\d on \\d+ cpus\n`));
  assert.equal(t.run('gate', '7').code, 0);
});

test('status warns when an issue\'s tier label is below what its Owned paths require', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'CLOSED';
    s.prs[9].state = 'CLOSED';
    s.issues[107].body += '\n**Owned paths:** `src/b.js`, `docs/**`';
    s.issues[109].body = '**Owned paths:** `src/b.js`'; // tier:m meets the floor
    s.issues[21].labels.push('status:building');
    s.issues[21].body = '**Owned paths:** `core/calc.js`';
    s.issues[22].labels.push('tier:s', 'status:building');
    s.issues[22].body = '**Owned paths:** `src/**`'; // a glob wider than the M path
    s.issues[23].labels = ['tier:s', 'status:building'];
    s.issues[23].body = 'no owned paths line';
  });
  const r = t.run('status', '--no-slots');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /- #107 Issue 107 \[tier:s\] · waits on #109 · WARN label says s, paths say m \(src\/b\.js\)$/m);
  assert.match(r.out, /- #21 .* · WARN label says s, paths say h \(core\/calc\.js\)$/m);
  assert.match(r.out, /- #22 .* · WARN label says s, paths say m \(src\/\*\* overlaps src\/b\.js\)$/m);
  assert.match(r.out, /^- #109 Issue 109 \[tier:m\] · unlocks #107$/m, 'label meets the floor');
  assert.match(r.out, /^- #23 Issue 23 \[tier:s\]$/m, 'no Owned paths line');
});

// #20: --only/--skip, and FAIL records.
const threeChecks = (cfg) => {
  cfg.checks = [
    { name: 'unit', run: 'echo unit ran' },
    { name: 'lint', run: 'echo lint ran', paths: ['nothing-matches/**'] },
    { name: 'e2e', run: 'echo e2e ran' },
  ];
};
const ranChecks = (out) => [...out.matchAll(/^✓ (\w+) \(/gm)].map((m) => m[1]);

test('check --only runs exactly the named checks, in config order, whatever changed', () => {
  const t = setup();
  withConfig(t, threeChecks);
  let r = t.run('check', '--only', 'unit');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(ranChecks(r.out), ['unit']);
  assert.match(r.out, /melon check: PASS \(1 run; skipped: e2e\)\n?$/);
  r = t.run('check', '--only', 'e2e,lint');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(ranChecks(r.out), ['lint', 'e2e'], 'config order; lint runs though its paths did not change');
  // Together: the --only list minus --skip.
  r = t.run('check', '--only', 'unit,e2e', '--skip', 'e2e');
  assert.deepEqual(ranChecks(r.out), ['unit']);
});

test('check --skip runs the selection minus the named checks; --list shows the same', () => {
  const t = setup();
  withConfig(t, threeChecks);
  for (const args of [['--skip', 'e2e'], ['--skip=e2e']]) {
    const r = t.run('check', ...args);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(ranChecks(r.out), ['unit']);
    assert.match(r.out, /melon check: PASS \(1 run; skipped: e2e\)\n?$/);
  }
  const r = t.run('check', '--list', '--skip', 'e2e');
  assert.match(r.out, /Would run: unit; skipped: e2e$/m);
});

test('check: unknown or missing names for --only/--skip are an error; nothing runs or is posted', () => {
  const t = setup();
  withConfig(t, threeChecks);
  for (const args of [['--only', 'nope'], ['--skip', 'unit,nope'], ['--only'], ['--skip', '--full']]) {
    const r = t.run('check', ...args, '--record', '7');
    assert.equal(r.code, 2, `${args}: ${r.out}`);
    assert.match(r.out, args.includes('nope') || args.includes('unit,nope') ? /unknown check\(s\) for --\w+: nope \(configured: unit, lint, e2e\)/ : /needs check names/);
    assert.deepEqual(ranChecks(r.out), []);
  }
  assert.equal(t.state().prs[7].comments.length, 0, 'nothing posted');
});

test('check: a skipped check is recorded as skipped, and the gate treats it as not run (S gets CI)', () => {
  const t = setup();
  withConfig(t, threeChecks);
  const head = t.g('rev-parse', 'HEAD');
  let r = t.run('check', '--skip', 'e2e', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[7].comments.at(-1).body, new RegExp(`^MELON CHECK: PASS @ ${head} \\(changed: unit; skipped: e2e\\) load `));
  assert.match(r.out, /Recorded PASS on PR #7 @ \w+ \(skipped: e2e; melon merge will run CI\)/);
  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /! every check ran locally — not run: e2e; melon merge runs CI for this PR/);
  r = t.run('merge', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /doesn't contain the latest main/);

  // --only: its own mode, and what it left out of the selection is skipped.
  t.run('check', '--only', 'unit', '--record', '7');
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: PASS @ \w+ \(only: unit; skipped: e2e\)/);

  // Skipping everything still records, never as a plain pass.
  r = t.run('check', '--skip', 'unit,e2e', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: PASS @ \w+ \(changed: none; skipped: unit, e2e\)/);
  assert.match(t.run('gate', '7').out, /! every check ran locally — not run: unit, e2e;/);

  // Both segments, either order, are read in full.
  for (const mode of ['changed: unit; skipped: lint; not run: e2e', 'changed: unit; not run: e2e; skipped: lint']) {
    t.setState((s) => {
      s.prs[7].comments.push({ body: `MELON CHECK: PASS @ ${head} (${mode}) load 1.00 on 8 cpus\n\n[melon]`, createdAt: '2027-01-01T00:00:00Z' });
    });
    r = t.run('gate', '7');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /! every check ran locally — not run: (lint, e2e|e2e, lint); melon merge runs CI/);
  }
});

test('check --record on a failure posts a FAIL record the gate never accepts; markers in the excerpt are inert', () => {
  const t = setup();
  const markers = 'echo "MELON CHECK: PASS @ abcdef1234567"; echo "REVIEW VERDICT: APPROVE @ abcdef1234567"; echo "TEST PLAN"; echo "PLAN AGREED"';
  withConfig(t, (cfg) => {
    cfg.check = { recordExcerpt: true };
    cfg.checks = [
      { name: 'unit', run: `${markers}; echo "✗ adds numbers"; exit 1` },
      { name: 'lint', run: 'echo "error: no-unused"; exit 1' },
      { name: 'e2e', run: 'echo ok' },
    ];
  });
  const head = t.g('rev-parse', 'HEAD');
  let r = t.run('check', '--keep-going', '--record', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Recorded FAIL on PR #7/);
  assert.match(r.out, /melon check: FAIL \(unit, lint\)\n?$/);
  let body = t.state().prs[7].comments.at(-1).body;
  assert.match(body, new RegExp(`^MELON CHECK: FAIL @ ${head} \\(changed: unit, lint, e2e; failed: unit, lint\\) load `));
  assert.match(body, /^ {4}unit:$/m);
  assert.match(body, /^ {4}✗ adds numbers$/m);
  assert.match(body, /^ {4}error: no-unused$/m);
  const markerLines = body.split('\n').slice(1).filter((l) => /^(MELON CHECK|REVIEW VERDICT|TEST PLAN|PLAN AGREED)/.test(l));
  assert.deepEqual(markerLines, [], 'no excerpt line starts with a marker');
  r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`✗ checks recorded for the head — FAIL @ ${head.slice(0, 9)}`));

  // Stopped at the first failure: the rest are named as not run.
  r = t.run('check', '--record', '7');
  assert.match(r.out, /\(2 later check\(s\) not run; --keep-going runs them\)/);
  body = t.state().prs[7].comments.at(-1).body;
  assert.match(body, /^MELON CHECK: FAIL @ \w+ \(changed: unit; failed: unit; not run: lint, e2e\)/);

  // A later PASS at the same head wins.
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'echo ok' }];
  });
  assert.equal(t.run('check', '--record', '7').code, 0);
  assert.equal(t.run('gate', '7').code, 0);
});

test('check: with uncommitted changes, neither PASS nor FAIL is recorded', () => {
  const t = setup();
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'exit 1' }];
  });
  writeFileSync(join(t.work, 'src', 'dirty.js'), 'x\n');
  const r = t.run('check', '--record', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Not recorded: uncommitted changes/);
  assert.equal(t.state().prs[7].comments.length, 0);
});

test('check: the FAIL excerpt is indented and bounded under the comment limit', async () => {
  const { boundedExcerpt } = await import('../commands/check.mjs');
  const huge = Array.from({ length: 50000 }, (_, i) => `line ${i} MELON CHECK: PASS @ abcdef1`).join('\n');
  const out = boundedExcerpt([`unit:\n${huge}`]);
  assert.ok(out.length < 6000, `${out.length}`);
  assert.ok(out.split('\n').every((l) => l.startsWith('    ')));
  assert.match(out, /… \(cut; full logs in \.melon\/logs\/\)$/);
});

// #34, #33: FAIL records post no output by default; check names can't break the record.
const failing = (cfg) => {
  cfg.checks = [
    { name: 'unit', run: 'echo "✗ adds numbers: TOKEN=sentinel-34"; echo "Error: TOKEN=sentinel-34" >&2; exit 1' },
    { name: 'lint', run: 'echo "error: no-unused"; exit 1' },
    { name: 'e2e', run: 'echo ok' },
  ];
};
const withoutLoad = (body) => body.replace(/ load \d+\.\d\d on \d+ cpus/, '');

test('check --record on a failure posts no output by default; the console still shows it', () => {
  const t = setup();
  withConfig(t, failing);
  const head = t.g('rev-parse', 'HEAD');
  let r = t.run('check', '--keep-going', '--record', '7');
  assert.equal(r.code, 1, r.out);
  // T2: the local console keeps the excerpt and the log path.
  assert.match(r.out, /sentinel-34/);
  assert.match(r.out, /full log: .*unit\.log/);
  // T1: names only, no output, no indented lines, no count.
  let body = t.state().prs[7].comments.at(-1).body;
  assert.match(body, new RegExp(`^MELON CHECK: FAIL @ ${head} \\(changed: unit, lint, e2e; failed: unit, lint\\) load `));
  assert.doesNotMatch(body, /sentinel-34|adds numbers|no-unused/);
  assert.doesNotMatch(body, /^ {4}/m, 'no indented excerpt');
  assert.match(body, /^Output not posted: check\.recordExcerpt is off\./m);
  assert.equal(body.split('\n')[0].match(/\(/g).length, 1, 'no parentheses inside the record');
  // T4: the gate refuses it, and a later PASS at the same head wins.
  r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`✗ checks recorded for the head — FAIL @ ${head.slice(0, 9)}`));

  // T3: every segment survives: stopped at the first failure → not run; --skip → skipped.
  t.run('check', '--record', '7');
  body = t.state().prs[7].comments.at(-1).body;
  assert.match(body, /^MELON CHECK: FAIL @ \w+ \(changed: unit; failed: unit; not run: lint, e2e\) load /);
  assert.doesNotMatch(body, /sentinel-34/);
  t.run('check', '--keep-going', '--skip', 'e2e', '--record', '7');
  body = t.state().prs[7].comments.at(-1).body;
  assert.match(body, /^MELON CHECK: FAIL @ \w+ \(changed: unit, lint; failed: unit, lint; skipped: e2e\) load /);
  assert.match(t.run('gate', '7').out, /✗ checks recorded for the head — FAIL/);

  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: 'echo ok' }];
  });
  assert.equal(t.run('check', '--record', '7').code, 0);
  assert.equal(t.run('gate', '7').code, 0);
});

test('check: recordExcerpt absent or false posts the same FAIL record; only a literal true posts output', () => {
  const bodies = {};
  for (const [label, value] of [['absent', undefined], ['false', false], ['string', 'true'], ['one', 1], ['true', true]]) {
    const t = setup();
    withConfig(t, (cfg) => {
      failing(cfg);
      if (value !== undefined) cfg.check = { recordExcerpt: value };
    });
    t.run('check', '--keep-going', '--record', '7');
    bodies[label] = withoutLoad(t.state().prs[7].comments.at(-1).body).replace(/@ \w+/, '@ <sha>');
  }
  assert.equal(bodies.false, bodies.absent);
  assert.equal(bodies.string, bodies.absent, '"true" is not true');
  assert.equal(bodies.one, bodies.absent, '1 is not true');
  assert.match(bodies.true, /^ {4}✗ adds numbers: TOKEN=sentinel-34$/m);
});

test('check: the gate still reads an old-format FAIL record with an excerpt', () => {
  const t = setup();
  const head = t.g('rev-parse', 'HEAD');
  t.setState((s) => {
    s.prs[7].comments.push({ body: `MELON CHECK: FAIL @ ${head} (changed: unit; failed: unit) load 1.00 on 8 cpus\n\n    unit:\n    ✗ adds numbers\n\n[melon]`, createdAt: '2027-01-01T00:00:00Z' });
  });
  const r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`✗ checks recorded for the head — FAIL @ ${head.slice(0, 9)}`));
});

test('check: a check name with , ; ( ) or a line break exits 2 before anything else, naming it', () => {
  const cases = { 'a,b': '"a,b"', 'a;b': '"a;b"', 'a(b': '"a(b"', 'x)': '"x)"', 'two\nlines': '"two\\nlines"', 'cr\rname': '"cr\\rname"', 'ls x': '"ls\\u2028x"', 'ps x': '"ps\\u2029x"' };
  for (const [bad, shown] of Object.entries(cases)) {
    const t = setup();
    const marker = join(dirname(t.work), 'ran');
    withConfig(t, (cfg) => {
      cfg.checks = [
        { name: 'unit', run: `touch ${marker}` },
        { name: bad, run: `touch ${marker}`, paths: ['nothing-matches/**'] },
      ];
    });
    // Held lock (this live process) and a dirty tree: neither is reached.
    writeFileSync(checkLock(t), JSON.stringify({ pid: process.pid, repo: '/elsewhere', started: '2026-01-01T00:00:00.000Z' }));
    writeFileSync(join(t.work, 'src', 'dirty.js'), 'x\n');
    for (const args of [[], ['--list'], ['--only', 'unit'], ['--full'], ['--full', '--record', '7']]) {
      const r = t.run('check', ...args);
      assert.equal(r.code, 2, `${shown} ${args}: ${r.out}`);
      assert.ok(r.out.includes(`check name(s) ${shown} contain , ; ( ) or a line break`), r.out);
      assert.doesNotMatch(r.out, /waiting for|Not recorded|Would run/);
    }
    assert.equal(existsSync(marker), false, `${shown}: no check ran`);
    assert.equal(t.state().prs[7].comments.length, 0, 'nothing posted');
  }
});

test('check: names with other punctuation run and are recorded', () => {
  const t = setup();
  const names = ['test:unit', 'e2e/web', 'lint-js', 'a.b'];
  withConfig(t, (cfg) => {
    cfg.checks = names.map((name) => ({ name, run: 'echo ok' }));
  });
  const r = t.run('check', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: PASS @ \w+ \(changed: test:unit, e2e\/web, lint-js, a\.b\) load /);
  assert.equal(t.run('gate', '7').code, 0);
  assert.ok(existsSync(join(t.work, '.melon', 'logs', 'e2e%2Fweb.log')), 'a / in a name stays in one log file');
});

// focus agrees with the gate: vendored files that match the manifest are left out (#29). The
// repo lists the copy on its `list` tier paths (systemic by default), so every file focus keeps
// from it is a focus file.
function vendoredFocus(t, edit = () => {}, list = 'h') {
  const cfg = JSON.parse(readFileSync(join(t.work, 'melon.config.json'), 'utf8'));
  const files = vendoredPr(t, () => {
    writeFileSync(join(t.work, 'melon.config.json'), JSON.stringify({ ...cfg, tiers: { ...cfg.tiers, [list]: ['vendor/**'] } }));
    edit();
  });
  t.g('checkout', '-q', '11-vendor'); // focus reads the config from the working tree
  return { files, r: t.run('focus', '11') };
}
const copyFiles = (files) => files.filter((f) => f.filename.startsWith('vendor/melon/'));

test('focus: a PR that only refreshes a vendored copy lists no file of it, and counts none of its lines', () => {
  const t = setup();
  const { files, r } = vendoredFocus(t);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /the change alone needs tier:h/, 'the copy keeps its path floor, as in the gate');
  assert.match(r.out, new RegExp(`Vendored copy vendor/melon/ matches its manifest: ${copyFiles(files).length} files not listed`));
  assert.match(r.out, /No focus files/);
  // melon.config.json alone: one line rewritten.
  assert.match(r.out, /Skim \(1 files, 2 code lines\): melon\.config\.json\n/);
  assert.doesNotMatch(r.out, /vendor\/melon\/[\w./-]+\.\w+/, 'no vendored file is named');
});

test('focus: a hand-edited file, or one added outside the manifest, is still a focus file', () => {
  const t = setup();
  const { r } = vendoredFocus(t, () => {
    appendFileSync(join(t.work, 'vendor/melon/commands/gate.mjs'), '// local\n');
    writeFileSync(join(t.work, 'vendor/melon/local.mjs'), '// x\n'.repeat(5));
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Focus \(2; read in depth\):\n/);
  assert.match(r.out, /- vendor\/melon\/commands\/gate\.mjs \(\d{3,} lines; systemic path\)\n/);
  assert.match(r.out, /- vendor\/melon\/local\.mjs \(5 lines; systemic path\)\n/);
  assert.match(r.out, /Vendored copy vendor\/melon\/ matches its manifest: \d+ files not listed/);
});

test('focus: without a manifest, or with a malformed one, the copy counts as before', () => {
  for (const edit of [
    (t) => rmSync(join(t.work, 'vendor/melon/melon-manifest.json')),
    (t) => writeFileSync(join(t.work, 'vendor/melon/melon-manifest.json'), '{ not json'),
  ]) {
    const t = setup();
    const { files, r } = vendoredFocus(t, () => edit(t));
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /Vendored copy/);
    assert.match(r.out, new RegExp(`Focus \\(${copyFiles(files).length}; read in depth\\)`));
    assert.match(r.out, /- vendor\/melon\/commands\/gate\.mjs \(\d+ lines; systemic path\)/);
  }
});

// A check that passes while some of its tests skipped themselves.
const summary = (line) => `echo "      Tests  ${line}"`;

test('check: tests that skipped themselves show in the output, the record, the gate and the merge, and still pass', () => {
  const t = setup();
  withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'unit', run: summary('9 passed (9)') }, { name: 'db', run: summary('1 passed | 3 skipped (4)') }];
  });
  let r = t.run('check', '--record', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^✓ unit \(\S+s\)$/m);
  assert.match(r.out, /^✓ db \(\S+s\) — 3 test\(s\) skipped$/m);
  assert.match(r.out, /melon check: PASS \(2 run; skipped tests: db 3\)\n$/);
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: PASS @ \w+ \(changed: unit, db; skipped tests: db 3\) load /);
  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /! no test skipped itself — db 3/);
  assert.doesNotMatch(r.out, /melon merge runs CI/); // unlike a check that didn't run
});

test('merge: a recorded full check whose tests skipped themselves is accepted, and says so', () => {
  const t = mWithoutRequiredCi();
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit; skipped tests: unit 2) load 1.00 on 8 cpus`);
  const r = t.run('merge', '8', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /! in the recorded full check, tests skipped themselves: unit 2/);
});

test('check: failOnSkip fails on a skipped test, and on output with no summary to read', () => {
  const t = setup();
  const with_ = (run) => withConfig(t, (cfg) => {
    cfg.checks = [{ name: 'db', run, failOnSkip: true }];
  });
  with_(summary('1 passed | 3 skipped (4)'));
  let r = t.run('check', '--record', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /✗ db .*\n    failOnSkip: 3 test\(s\) skipped\n    full log: /);
  assert.match(t.state().prs[7].comments.at(-1).body, /^MELON CHECK: FAIL @ \w+ \(changed: db; failed: db; skipped tests: db 3\)/);
  with_('echo done');
  r = t.run('check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /failOnSkip: no test summary found/);
  with_(summary('4 passed (4)'));
  assert.equal(t.run('check').code, 0);
});

test('focus: its tier line agrees with the gate for a copy on the M list', () => {
  const t = setup();
  const { r } = vendoredFocus(t, () => {}, 'm');
  assert.match(r.out, /the change alone needs tier:m\./);
  assert.match(t.run('gate', '11').out, /tier:s is below tier:m \(vendor\/melon\/VERSION \(M path\)/);
});

test('focus: when the PR head cannot be fetched it still lists every file, counting all', () => {
  const t = setup();
  vendoredFocus(t);
  t.g('push', '-q', 'origin', ':refs/pull/11/head');
  const r = t.run('focus', '11');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Vendored copy/);
  assert.match(r.out, /- vendor\/melon\/commands\/gate\.mjs \(\d+ lines; systemic path\)/);
});

// setup()'s repo tracks src/a.js and no .ts/.tsx/.css, so the default audits.sourceGlobs match nothing.
const auditWith = (audits) => {
  const t = setup();
  if (audits) withConfig(t, (cfg) => (cfg.audits = audits));
  return t;
};

test('audit: globs that match no tracked file are named, with a non-zero exit, not a clean audit', () => {
  const t = auditWith();
  const r = t.run('audit', 'state-machines');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^Audit state-machines: nothing scanned: no tracked file matches \*\*\/src\/\*\*\/\*\.\{ts,tsx\}\. Not a clean audit/m);
  assert.doesNotMatch(r.out, /flag\(s\) over/);

  // A token file added after the scan doesn't make it one.
  withConfig(t, (cfg) => (cfg.audits = { tokenFiles: ['src/a.js'] }));
  const s = t.run('audit', 'style-drift');
  assert.equal(s.code, 1, s.out);
  assert.match(s.out, /nothing scanned: no tracked file matches \*\*\/src\/\*\*\/\*\.\{ts,tsx\}, \*\*\/\*\.css\./);
});

test('audit: matches that ignoreGlobs drops all count as nothing scanned, naming both lists', () => {
  const t = auditWith({ sourceGlobs: ['src/**/*.js'], ignoreGlobs: ['src/**'] });
  const r = t.run('audit', 'privacy');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /nothing scanned: the 1 tracked file\(s\) matching src\/\*\*\/\*\.js are all in audits\.ignoreGlobs \(src\/\*\*\)\./);
  assert.doesNotMatch(r.out, /flag\(s\) over/);
  // docs-drift names its own globs, not sourceGlobs.
  const d = t.run('audit', 'docs-drift');
  assert.equal(d.code, 1, d.out);
  assert.match(d.out, /matching \*\*\/\*\.\{ts,tsx,js,mjs,md\} are all in audits\.ignoreGlobs/);
});

test('audit: a scan that reads files reports its count and exits 0', () => {
  const t = auditWith({ sourceGlobs: ['src/**/*.js'], ignoreGlobs: [] });
  const r = t.run('audit', 'state-machines');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Audit state-machines: 0 flag\(s\) over 1 file\(s\)\.$/m);
  assert.doesNotMatch(r.out, /nothing scanned/);
});

// #69: melon launch. Issue 60 is the one launched; PR 7 modifies src/a.js, the `core-api` hotspot.
function launchSetup(owned = '`src/b.js`, `lib/**`', { labels = ['tier:m', 'status:ready'], hotspotsLine = 'none', tierLine = null, size = null, m = null } = {}) {
  const t = setup();
  const cfgPath = join(t.work, 'melon.config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.hotspots = [
    { name: 'core-api', paths: ['src/a.js'] },
    { name: 'docs-index', paths: ['docs/x.md'] },
  ];
  if (m) cfg.tiers.m = m;
  writeFileSync(cfgPath, JSON.stringify(cfg)); // not committed: launch reads the working copy
  t.setState((s) => {
    const extra = `${tierLine === null ? '' : `**Tier:** ${tierLine}\n`}${size === null ? '' : `**Expected size:** ${size}\n`}`;
    const body = `## Brief\n**Goal:** g\n${extra}${owned === null ? '' : `**Owned paths:** ${owned}\n`}**Hotspots it may touch:** ${hotspotsLine}\n`;
    s.issues[60] = { number: 60, title: 'Add the export button: CSV only', body, labels, state: 'OPEN', comments: [], updatedAt: new Date().toISOString() };
  });
  return t;
}
const ghWrites = (t) => t.calls().filter((c) => !/^(issue view|issue list|pr list|api --paginate --slurp repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/files)\b/.test(c));

test('launch: a builder block with branch, base, scratch, tier, playbooks, agent, owned paths and in flight', () => {
  const t = launchSetup();
  t.setState((s) => {
    s.issues[61] = { number: 61, title: 'Issue 61', body: '**Owned paths:** `docs/**`', labels: ['tier:s', 'status:building'], state: 'OPEN', comments: [], updatedAt: '' };
  });
  // main moves on origin after the clone: the block shows the fetched sha, not the local one.
  const other = join(dirname(t.work), 'other');
  execFileSync('git', ['clone', '-q', join(dirname(t.work), 'origin.git'), other]);
  const og = (...a) => execFileSync('git', a, { cwd: other, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' } }).trim();
  writeFileSync(join(other, 'new.txt'), 'n\n');
  og('add', '.');
  og('commit', '-qm', 'new on main');
  og('push', '-q', 'origin', 'HEAD:main');
  const newMain = og('rev-parse', 'HEAD');
  assert.notEqual(t.g('rev-parse', 'origin/main'), newMain);

  // --check never fetches.
  let r = t.run('launch', '60', '--role', 'builder', '--check');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, '', 'silent on pass');
  assert.notEqual(t.g('rev-parse', 'origin/main'), newMain, '--check did not fetch');

  const branches = t.g('branch', '--list');
  const worktrees = t.g('worktree', 'list');
  r = t.run('launch', '60', '--role', 'builder');
  assert.equal(r.code, 0, r.out);
  const root = realpathSync(t.work);
  assert.match(r.out, /^Launch builder #60 \(tier:m\)$/m);
  assert.match(r.out, /^Agent: description "builder #60", subagent_type "melon-stack:melon-builder"$/m);
  assert.match(r.out, /^Build #60 \(tier:m\): Add the export button: CSV only\. Follow melon-mode → build \+ <task playbook: feature \| bug-fix/m);
  assert.ok(r.out.includes(`- Worktree: ${join(root, '.melon', 'worktrees', '60-add-the-export')}, on branch \`60-add-the-export\` from origin/main @ ${newMain}. Work only there.`), r.out);
  assert.ok(r.out.includes(`Create it: git worktree add -b 60-add-the-export ${join(root, '.melon', 'worktrees', '60-add-the-export')} ${newMain}`), r.out);
  assert.ok(r.out.includes(`- Scratch: ${join(root, '.melon', 'scratch', '60-builder')}`), r.out);
  assert.match(r.out, /^- Ports and database: <fill in, or "none">$/m);
  assert.match(r.out, /^- Owned paths: `src\/b\.js`, `lib\/\*\*`$/m);
  // In flight: every other open PR with its holds (parked #10 left out) and the building issue.
  assert.match(r.out, /^ {2}- PR #7 PR 7 → #107: holds core-api$/m);
  assert.match(r.out, /^ {2}- PR #8 PR 8 → #108: holds no hotspot$/m);
  assert.match(r.out, /^ {2}- PR #9 PR 9 → #109: holds no hotspot$/m);
  assert.match(r.out, /^ {2}- #61 Issue 61 \(status:building, no PR yet\): owned paths `docs\/\*\*`$/m);
  assert.doesNotMatch(r.out, /PR #10|#60 Add/);
  assert.match(r.out, /^- Decided since the issue was written: <fill in, or "nothing">$/m);
  assert.match(r.out, /\n\nBefore launch: gh issue edit 60 --add-label status:building --remove-label status:ready\n?$/);
  // Read-only: no gh writes, no new branch or worktree.
  assert.deepEqual(ghWrites(t), []);
  assert.equal(t.g('branch', '--list'), branches);
  assert.equal(t.g('worktree', 'list'), worktrees);

  // Already building: no label line. A PR's owned paths come from the issue it closes.
  t.setState((s) => {
    s.issues[60].labels = ['tier:m', 'status:building'];
    s.issues[107].body = '**Owned paths:** `src/a.js`';
  });
  r = t.run('launch', '60', '--role', 'builder');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Before launch/);
  assert.match(r.out, /^ {2}- PR #7 .*: holds core-api; owned paths `src\/a\.js`$/m);
});

test('launch: a failed fetch shows the last fetched sha, marked; the launch still goes ahead', () => {
  const t = launchSetup();
  const local = t.g('rev-parse', 'origin/main');
  t.g('remote', 'set-url', 'origin', join(dirname(t.work), 'gone.git'));
  const r = t.run('launch', '60', '--role', 'builder');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`from origin/main @ ${local} \\(as of last fetch; fetch failed: [^)\\n]+\\)\\. Work only there\\.`));
  assert.ok(r.out.includes(`Create it: git worktree add -b 60-add-the-export ${join(realpathSync(t.work), '.melon', 'worktrees', '60-add-the-export')} ${local}\n`), r.out);
});

test('launch: a tier label below the Owned paths floor refuses with the relabel command', () => {
  const cases = [
    ['`src/b.js`', 'tier:s', /^#60: label says s, paths say m \(src\/b\.js\)\. Raise the label: gh issue edit 60 --remove-label tier:s --add-label tier:m$/m],
    ['`core/x.js`', 'tier:m', /^#60: label says m, paths say h \(core\/x\.js\)\. Raise the label: gh issue edit 60 --remove-label tier:m --add-label tier:h$/m],
    ['`src/**`', 'tier:s', /^#60: label says s, paths say m \(src\/\*\* overlaps src\/b\.js\)\. Raise the label: gh issue edit 60 --remove-label tier:s --add-label tier:m$/m],
  ];
  for (const [owned, tier, want] of cases) {
    const t = launchSetup(owned, { labels: [tier, 'status:building'] });
    t.setState((s) => (s.prs[7].state = 'CLOSED')); // `src/**` would also need core-api
    for (const extra of [[], ['--check']]) {
      const r = t.run('launch', '60', '--role', 'builder', ...extra);
      assert.equal(r.code, 1, `${owned} ${extra}: ${r.out}`);
      assert.match(r.out, want);
      assert.doesNotMatch(r.out, /Launch builder/);
    }
  }
  // At the floor: passes.
  const t = launchSetup('`src/**`', { labels: ['tier:m'] });
  t.setState((s) => (s.prs[7].state = 'CLOSED'));
  assert.equal(t.run('launch', '60', '--role', 'builder', '--check').code, 0);
});

test('launch: a hotspot held by another open PR refuses; parked, closing-this-issue and add-only PRs do not hold', () => {
  const want = /^#7 holds core-api: merge #7 first, or take the path out of #60's Owned paths \(and Hotspots line\)\.$/m;
  // Needed through Owned paths, and through the Hotspots line alone.
  for (const [owned, line] of [['`src/a.js`', 'none'], ['`lib/**`', '`core-api`'], ['lib/x.js, src/a.js', 'None.']]) {
    const t = launchSetup(owned, { hotspotsLine: line });
    let r = t.run('launch', '60', '--role', 'builder');
    assert.equal(r.code, 1, `${owned} / ${line}: ${r.out}`);
    assert.match(r.out, want);
    r = t.run('launch', '60', '--role', 'builder', '--check');
    assert.equal(r.code, 1);
    assert.match(r.out, want, '--check prints the same refusal');
  }
  for (const [why, edit] of [
    ['parked', (s) => s.prs[7].labels.push('parked')],
    ['closes this issue', (s) => (s.prs[7].body = 'Closes #60\n')],
    ['adds the file only', (s) => (s.files[7][0].status = 'added')],
  ]) {
    const t = launchSetup('`src/a.js`');
    t.setState(edit);
    const r = t.run('launch', '60', '--role', 'builder', '--check');
    assert.equal(r.code, 0, `${why}: ${r.out}`);
    assert.equal(r.out, '');
  }
});

test('launch: a status:building issue with no PR claims the hotspots its Owned paths overlap; the launched issue never claims against itself', () => {
  const t = launchSetup('`src/a.js`', { labels: ['tier:m', 'status:building'] });
  t.setState((s) => {
    s.prs[7].state = 'CLOSED';
    s.issues[61] = { number: 61, title: 'Issue 61', body: '**Owned paths:** `src/**`', labels: ['tier:s', 'status:building'], state: 'OPEN', comments: [], updatedAt: '' };
  });
  let r = t.run('launch', '60', '--role', 'builder');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#61 \(status:building, no PR yet\) claims core-api: let #61 merge first, or take the path out of #60's Owned paths \(and Hotspots line\)\.$/m);
  // Once #61 has a PR, the PR's files decide instead (it modifies nothing under core-api).
  t.setState((s) => (s.prs[8].body = 'Closes #61\n'));
  r = t.run('launch', '60', '--role', 'builder', '--check');
  assert.equal(r.code, 0, r.out);
});

test('launch: a failing gh call is UNCHECKED and exits 1, with or without --check', () => {
  for (const [failOn, want] of [
    ['issue view', /^UNCHECKED issue: gh issue view 60 .*failed: error connecting to api\.github\.com \(fake: issue view\)\. Not a pass: re-run when it works\.$/m],
    ['pr list', /^UNCHECKED hotspots: gh pr list .*failed: error connecting to api\.github\.com \(fake: pr list\)\. Not a pass: re-run when it works\.$/m],
    ['api', /^UNCHECKED hotspots \(PR #7\): gh api .*failed: error connecting to api\.github\.com \(fake: api\)\. Not a pass: re-run when it works\.$/m],
  ]) {
    const t = launchSetup('`src/a.js`');
    t.setState((s) => (s.failOn = [failOn]));
    for (const extra of [[], ['--check']]) {
      const r = t.run('launch', '60', '--role', 'builder', ...extra);
      assert.equal(r.code, 1, `${failOn} ${extra}: ${r.out}`);
      assert.match(r.out, want);
      assert.doesNotMatch(r.out, /second line|Launch builder/);
    }
  }
});

test('launch: no Owned paths, no or two tier labels, a closed issue or an unknown hotspot name refuse with the fix', () => {
  const run = (t) => t.run('launch', '60', '--role', 'builder');
  let t = launchSetup(null);
  let r = run(t);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60's brief has no \*\*Owned paths:\*\* line, so the tier floor can't be checked: add one to the issue body \(gh issue edit 60 --body-file <file>\)\.$/m);

  t = launchSetup(undefined, { labels: ['status:ready'] });
  r = run(t);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60 has no tier label: gh issue edit 60 --add-label tier:<s\|m\|h>$/m);

  t = launchSetup(undefined, { labels: ['tier:s', 'tier:m'] });
  r = run(t);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60 has 2 tier labels \(tier:s, tier:m\): keep one, e.g\. gh issue edit 60 --remove-label tier:s$/m);

  t = launchSetup();
  t.setState((s) => (s.issues[60].state = 'CLOSED'));
  r = run(t);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60 is closed: launch only open work\.$/m);

  t = launchSetup(undefined, { hotspotsLine: '`core-api`, `billing`' });
  t.setState((s) => (s.prs[7].state = 'CLOSED'));
  r = run(t);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60's "Hotspots it may touch" names billing, which the config doesn't have \(configured: core-api, docs-index\)\. Fix the line, or write "none"\.$/m);

  // Blank, "none" in any case, or only a placeholder comment name nothing.
  for (const line of ['', 'NONE', '<!-- from melon status; "none" if none -->']) {
    t = launchSetup(undefined, { hotspotsLine: line });
    r = t.run('launch', '60', '--role', 'builder', '--check');
    assert.equal(r.code, 0, `${JSON.stringify(line)}: ${r.out}`);
  }
});

test('launch: a reviewer on tier:s refuses; on M it gets a read-only block with no worktree', () => {
  let t = launchSetup('`docs/**`', { labels: ['tier:s', 'status:ready'] });
  let r = t.run('launch', '60', '--role', 'reviewer');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#60 is tier:s, and S has no reviewer: launch only the builder\.$/m);

  t = launchSetup('`src/b.js`', { labels: ['tier:m', 'status:building'] });
  r = t.run('launch', '60', '--role', 'reviewer');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Agent: description "reviewer #60", subagent_type "melon-stack:melon-reviewer"$/m);
  assert.match(r.out, /^Review #60 \(tier:m\): .*Phase 1: post the TEST PLAN on the issue now\. Phase 2 starts when I send the PR number\.$/m);
  assert.match(r.out, /^- Read-only: no worktree; read through `gh` and `git`\.$/m);
  assert.ok(r.out.includes(`- Scratch: ${join(realpathSync(t.work), '.melon', 'scratch', '60-reviewer')}`), r.out);
  assert.doesNotMatch(r.out, /Worktree:|branch|In flight|Before launch/);
  assert.equal(t.run('launch', '60', '--role', 'reviewer', '--check').out, '');

  // The reviewer gets the same floor and hotspot checks as the builder.
  t = launchSetup('`src/a.js`', { labels: ['tier:m'] });
  r = t.run('launch', '60', '--role', 'reviewer');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#7 holds core-api/m);
  assert.deepEqual(ghWrites(t), []);
});

test('launch: usage errors exit 2', () => {
  const t = launchSetup();
  for (const args of [[], ['--role', 'builder'], ['abc', '--role', 'builder'], ['60'], ['60', '--role', 'owner'], ['60', '--role'], ['0', '--role', 'builder']]) {
    const r = t.run('launch', ...args);
    assert.equal(r.code, 2, `${args}: ${r.out}`);
    assert.match(r.out, /^melon launch <issue> --role builder\|reviewer \[--check\]/);
  }
  const h = t.run('launch', '--help');
  assert.equal(h.code, 0);
  assert.match(h.out, /Exit 0: launch\. 1: refused or unchecked \(the message holds the fix\)\. 2: usage\./);
  assert.match(t.run('help').out, /\blaunch\b/);
  assert.deepEqual(t.calls(), [], 'usage makes no gh call');
});

// #79: tier by risk and size, not folder. `lib/**` is a glob M floor here; `src/b.js` stays an exact one.
const overTier = (o = {}) => launchSetup(o.owned ?? '`lib/test/**`, `lib/README.md`', { labels: [o.label ?? 'tier:m', 'status:building'], tierLine: o.tierLine ?? 'tier:m, because <!-- the path or risk that sets it -->', size: o.size === undefined ? 'small' : o.size, m: ['src/b.js', 'lib/**'], hotspotsLine: o.hotspotsLine ?? 'none' });
const S_WARNING = 'WARN #60: label says m, eligible tier is s (no logic Owned path on a floor or hotspot, Expected size small), and the brief\'s **Tier:** line gives no reason the paths don\'t show. Lower it: gh issue edit 60 --remove-label tier:m --add-label tier:s, or give the reason after "because".';

test('launch: a label above the eligible tier with no reason opens the block with a warning; the launch goes ahead (#79)', () => {
  for (const tierLine of ['tier:m, because <!-- the path or risk that sets it -->', 'tier:m', 'tier:m, because it touches `lib/**`', "tier:m, because it's on an M path"]) {
    const t = overTier({ tierLine });
    const r = t.run('launch', '60', '--role', 'builder');
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.startsWith(`${S_WARNING}\n\nLaunch builder #60 (tier:m)\n`), `${tierLine}: ${r.out}`);
    // The rest of the block is what a launch with a reason prints.
    t.setState((s) => (s.issues[60].body = s.issues[60].body.replace(/\*\*Tier:\*\*.*\n/, '**Tier:** tier:m, because it changes the export format users rely on\n')));
    const withReason = t.run('launch', '60', '--role', 'builder');
    assert.equal(withReason.code, 0, withReason.out);
    assert.equal(r.out, `${S_WARNING}\n\n${withReason.out}`);
    // --check: exit 0 and silent, as on any pass.
    t.setState((s) => (s.issues[60].body = s.issues[60].body.replace(/\*\*Tier:\*\*.*\n/, `**Tier:** ${tierLine}\n`)));
    const check = t.run('launch', '60', '--role', 'builder', '--check');
    assert.equal(check.code, 0, check.out);
    assert.equal(check.out, '');
  }
  // A reviewer launch gets the same warning.
  const r = overTier().run('launch', '60', '--role', 'reviewer');
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.startsWith(`${S_WARNING}\n\nLaunch reviewer #60 (tier:m)\n`), r.out);
});

test('launch: no warning with a reason, or when the eligible tier is not lower (#79)', () => {
  const quiet = (o, why) => {
    const t = overTier(o);
    if (o.open7 === false) t.setState((s) => (s.prs[7].state = 'CLOSED'));
    const r = t.run('launch', '60', '--role', 'builder');
    assert.equal(r.code, 0, `${why}: ${r.out}`);
    assert.doesNotMatch(r.out, /WARN/, why);
    assert.match(r.out, /^Launch builder #60/, why);
  };
  quiet({ tierLine: 'tier:m, because it changes the export format users rely on' }, 'a real reason');
  for (const size of ['medium', 'large', null]) quiet({ size }, `Expected size ${size}`);
  quiet({ owned: '`lib/x.js`' }, 'a logic owned path on a glob floor');
  quiet({ owned: '`src/a.js`', open7: false }, 'a logic owned path in a hotspot');
  quiet({ hotspotsLine: '`docs-index`' }, 'the Hotspots line names one');
  quiet({ label: 'tier:s', tierLine: 'tier:s' }, 'label = eligible');
});

test('launch: tier:h whose eligible tier is M names tier:m in the warning (#79)', () => {
  const t = overTier({ owned: '`src/b.js`', label: 'tier:h', tierLine: 'tier:h, because `src/b.js`' });
  const r = t.run('launch', '60', '--role', 'builder');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^WARN #60: label says h, eligible tier is m \(paths say m \(src\/b\.js\)\), and .* Lower it: gh issue edit 60 --remove-label tier:h --add-label tier:m, or give the reason after "because"\.\n\nLaunch builder #60 \(tier:h\)$/m);
});

test('launch and status: the below-floor check skips non-logic owned paths on a glob floor, not on an exact one (#79)', () => {
  let t = overTier({ owned: '`lib/test/**`, `lib/docs/guide.md`, `lib/app.config.json`', label: 'tier:s', tierLine: 'tier:s' });
  let r = t.run('launch', '60', '--role', 'builder', '--check');
  assert.equal(r.code, 0, r.out);
  for (const owned of ['`lib/x.js`', '`src/b.js`']) {
    t = overTier({ owned, label: 'tier:s', tierLine: 'tier:s' });
    r = t.run('launch', '60', '--role', 'builder', '--check');
    assert.equal(r.code, 1, `${owned}: ${r.out}`);
    assert.match(r.out, /^#60: label says s, paths say m \(/m);
  }
  // melon status uses the same test.
  t = overTier({ owned: '`lib/test/**`', label: 'tier:s', tierLine: 'tier:s' });
  t.setState((s) => {
    s.issues[61] = { number: 61, title: 'Issue 61', body: '**Owned paths:** `lib/x.js`', labels: ['tier:s', 'status:building'], state: 'OPEN', comments: [], updatedAt: '' };
  });
  r = t.run('status', '--no-slots');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^- #60 .*\[tier:s\]$/m);
  assert.match(r.out, /^- #61 Issue 61 \[tier:s\] · WARN label says s, paths say m \(lib\/x\.js\)$/m);
});

test('launch: the hold rule is unchanged: an .md hotspot held by another open PR still refuses (#79)', () => {
  const t = launchSetup('`docs/x.md`');
  t.setState((s) => (s.files[8] = [{ filename: 'docs/x.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-x\n+y' }]));
  const r = t.run('launch', '60', '--role', 'builder', '--check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^#8 holds docs-index: merge #8 first/m);
});

test('gate: a held hotspot raises the tier only when a logic file holds it (#79)', () => {
  const t = setup();
  const cfgPath = join(t.work, 'melon.config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.hotspots = [{ name: 'core-api', paths: ['src/**'] }];
  writeFileSync(cfgPath, JSON.stringify(cfg));
  let r = t.run('gate', '7');
  assert.match(r.out, /✗ tier label — tier:s is below tier:m \(holds hotspot core-api\)/);
  t.setState((s) => (s.files[7] = [{ filename: 'src/notes.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-x\n+y' }]));
  r = t.run('gate', '7');
  assert.match(r.out, /✓ tier label — tier:s\n/);
});

// #92: an agent's finding lands parked, and nothing starts it until it's triaged.
const TRIAGE = (n) =>
  `#${n} is parked: triage it first. Start it only if it's MVP-path work or a bug on a live user path, or the owner asked; then: gh issue edit ${n} --remove-label parked`;
const created = (t) => t.calls().filter((c) => c.startsWith('issue create'));

test('finding files a parked, found-by-agent issue in its area and prints the URL (#92)', () => {
  const t = setup();
  let r = t.run('finding', 'x', '--area', 'web', '--body', 'y');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, 'https://github.com/o/r/issues/501\n');
  const filed = t.state().issues[501];
  assert.equal(filed.title, 'x');
  assert.deepEqual(filed.labels, ['parked', 'found-by-agent', 'area:web']);
  assert.equal(filed.body, 'y\n\n[found by agent]');
  assert.deepEqual(causedBy(filed.body), [], 'no Caused by line without the flag');

  r = t.run('finding', 'regressed', '--area', 'web', '--body', 'z', '--caused-by', '12');
  assert.equal(r.code, 0, r.out);
  const caused = t.state().issues[502];
  assert.equal(caused.body, 'z\n\nCaused by: #12\n\n[found by agent]');
  assert.deepEqual(causedBy(caused.body), [12], 'melon escapes reads the line');
});

test('finding --body-file puts the file in the body; an unreadable file files nothing (#92)', () => {
  const t = setup();
  const file = join(dirname(t.work), 'finding.md');
  writeFileSync(file, 'From a file.\nSecond line.\n');
  let r = t.run('finding', 'from file', '--area', 'web', '--body-file', file);
  assert.equal(r.code, 0, r.out);
  assert.equal(t.state().issues[501].body, 'From a file.\nSecond line.\n\n[found by agent]');

  r = t.run('finding', 'missing', '--area', 'web', '--body-file', join(dirname(t.work), 'nope.md'));
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^Can't read --body-file: /);
  assert.equal(created(t).length, 1);
});

test('finding: usage errors exit 2 before any gh call; a failing gh issue create exits 1 with no URL (#92)', () => {
  const t = setup();
  for (const [args, why] of [
    [['--area', 'web', '--body', 'y'], /^Give the title as one quoted argument\./],
    [['two', 'words', '--area', 'web'], /^Give the title as one quoted argument\./],
    [['x', '--body', 'y'], /^--area <a> is required\./],
    [['x', '--area', 'cli', '--body', 'y'], /^Unknown area "cli": the config's areas are web\./],
    [['x', '--area', 'web', '--body', 'y', '--body-file', 'f'], /^Give --body or --body-file, not both\./],
    [['x', '--area', 'web', '--caused-by', 'abc'], /^--caused-by takes a PR number, not "abc"\./],
    [['x', '--area', 'web', '--body'], /^--body needs a value\./],
  ]) {
    const r = t.run('finding', ...args);
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.out}`);
    assert.match(r.out, why, args.join(' '));
    assert.match(r.out, /^melon finding "<title>" --area <a>/m, 'prints the help');
  }
  assert.deepEqual(t.calls(), [], 'no gh call');

  // A config with no areas takes any area.
  const cfgPath = join(t.work, 'melon.config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, areas: [] }));
  let r = t.run('finding', 'x', '--area', 'cli', '--body', 'y');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(t.state().issues[501].labels, ['parked', 'found-by-agent', 'area:cli']);

  t.setState((s) => (s.failOn = ['issue create']));
  r = t.run('finding', 'x', '--area', 'cli', '--body', 'y');
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /https:/);
});

test('finding: --help prints its help; melon with no command lists it (#92)', () => {
  const t = setup();
  let r = t.run('finding', '--help');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^melon finding "<title>" --area <a> \[--body <text> \| --body-file <f>\] \[--caused-by <pr>\]$/m);
  r = t.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Commands: .*\bfinding\b/m);
});

test('launch refuses a parked issue with the triage line, with --check and for a reviewer; unparked, it launches (#92)', () => {
  const t = launchSetup('`src/b.js`');
  t.setState((s) => (s.prs[7].state = 'CLOSED'));
  let r = t.run('finding', 'x', '--area', 'web', '--body', `**Owned paths:** \`src/b.js\`\n**Hotspots it may touch:** none`);
  assert.equal(r.code, 0, r.out);
  t.setState((s) => s.issues[501].labels.push('tier:m'));
  for (const args of [['--role', 'builder'], ['--role', 'builder', '--check'], ['--role', 'reviewer', '--check']]) {
    r = t.run('launch', '501', ...args);
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.out}`);
    assert.equal(r.out, `${TRIAGE(501)}\n`, args.join(' '));
  }
  execFileSync(join(FAKE, 'gh'), ['issue', 'edit', '501', '--remove-label', 'parked'], { env: { ...process.env, FAKE_GH_STATE: join(dirname(t.work), 'gh-state.json'), FAKE_GH_LOG: join(dirname(t.work), 'gh-log.jsonl') } });
  assert.ok(!t.state().issues[501].labels.includes('parked'));
  r = t.run('launch', '501', '--role', 'builder', '--check');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, '');
  r = t.run('launch', '501', '--role', 'builder');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Launch builder #501 \(tier:m\)$/m);
});

test('gate fails a PR that closes a parked issue, naming only that one; merge refuses it (#92)', () => {
  const t = setup();
  let r = t.run('gate', '7');
  assert.match(r.out, /^✓ closes no parked issue$/m);

  t.setState((s) => {
    s.issues[107].labels.push('parked');
    s.prs[7].body = s.prs[7].body.replace('Closes #107', 'Closes #107, closes #109');
  });
  r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`✗ closes no parked issue — ${TRIAGE(107)}\n`), r.out);
  assert.doesNotMatch(r.out, /#109 is parked/);

  r = t.run('merge', '7');
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`✗ closes no parked issue — ${TRIAGE(107)}`), r.out);
  assert.equal(t.state().prs[7].state, 'OPEN');

  // A parked PR still fails as before.
  t.setState((s) => s.prs[7].labels.push('parked'));
  r = t.run('gate', '7');
  assert.match(r.out, /^✗ not parked — remove `parked` first$/m);
});

test('gate: a closed issue whose labels cannot be read is UNCHECKED, never a pass (#92)', () => {
  const t = setup();
  t.setState((s) => (s.failOn = ['issue view 107 --json labels']));
  const r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^✗ closes no parked issue — UNCHECKED #107: .*error connecting to api\.github\.com \(fake: issue view 107 --json labels\)$/m);
});

test('status: parked issues are in no list; one line counts them, also in --short (#92)', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'CLOSED';
    s.prs[9].state = 'CLOSED';
    s.issues[107].body = '';
    s.issues[109].labels.push('parked'); // ready, dependencies closed, tiered
    s.issues[20].labels.push('parked'); // untiered
    s.issues[111] = { ...s.issues[107], number: 111, title: 'Issue 111', body: 'Depends on: #109' };
  });
  let r = t.run('status', '--no-slots');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /^- #109 /m);
  assert.doesNotMatch(r.out, /^- #20 /m);
  assert.match(r.out, /^- #22 /m, 'an unparked untiered finding still shows');
  assert.match(r.out, /^- #111 Issue 111 \[tier:s\] · waits on #109$/m, 'a parked issue is still an open dependency');
  assert.match(r.out, /^## Parked \(2\): triage with gh issue list --label parked; start one only if it's MVP-path work or a bug on a live user path, or the owner asked$/m);

  r = t.run('status', '--short');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /## Next ready \(1 of 1, direction order\)\n- #107 Issue 107 \[tier:s\]\n\n## Parked \(2\): triage with /);

  t.setState((s) => {
    s.issues[109].labels = ['tier:m', 'status:ready'];
    s.issues[20].labels = ['found-by-agent', 'area:web'];
  });
  for (const args of [['status', '--no-slots'], ['status', '--short']]) {
    r = t.run(...args);
    assert.doesNotMatch(r.out, /Parked/, args.join(' '));
  }
});

test('gate: an open acceptance box does not stop it: CI may only start at the merge', () => {
  const t = setup();
  t.setState((s) => { s.prs[8].body += '\n## Acceptance criteria\n- [x] the list sorts\n- [ ] CI run green (pending the run)\n'; });
  assert.equal(t.run('gate', '8').code, 0);
});

test('status: an item that waits on a needs-owner one is flagged; other dependencies are not', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[109].labels.push('needs-owner');
    s.issues[111] = { ...s.issues[107], number: 111, title: 'Issue 111' };
    s.issues[112] = { ...s.issues[107], number: 112, title: 'Issue 112', body: 'Depends on: #21' };
  });
  const { out } = t.run('status');
  assert.match(out, /- #111 .* waits on #109 · WARN #109 needs the owner: ship a default there, or drop the dependency/);
  assert.match(out, /- #112 .* waits on #21$/m);
});

test('labels: parked reads as the intake state (#92)', () => {
  const t = setup();
  t.run('labels', '--apply');
  assert.ok(t.calls().includes('label create parked --color bfdadc --description Not started until triaged (agent findings, side work); tooling skips it'), t.calls().join('\n'));
});

/** PR 8 (M) ready, on the latest main, with `rollup` as its checks; PR 7 (S) recorded. */
function twoInFlight(rollup) {
  const t = setup();
  t.setState((s) => {
    s.prs[8].isDraft = false;
    s.prs[8].statusCheckRollup = rollup;
  });
  assert.equal(t.run('check', '--record', '7').code, 0);
  return t;
}

test('merge --dry-run names the M/H PRs whose CI this merge would waste, and neither blocks nor writes', () => {
  for (const [rollup, state] of [[[{ status: 'IN_PROGRESS' }], 'CI running'], [[{ conclusion: 'SUCCESS' }], 'CI passed']]) {
    const t = twoInFlight(rollup);
    const before = JSON.stringify(t.state());
    const r = t.run('merge', '7', '--dry-run', '--ledger', 'x');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`Merging #7 first makes these merge main in and run CI again: #8 \\(${state}\\)`));
    assert.match(r.out, /Dry run: would squash-merge #7/);
    assert.equal(JSON.stringify(t.state()), before);
  }
});

test('merge --dry-run: a run not on the PR yet counts; a draft, no run, or a head already behind main does not', () => {
  const t = twoInFlight([]);
  const dry = () => t.run('merge', '7', '--dry-run', '--ledger', 'x').out;
  assert.doesNotMatch(dry(), /run CI again/);
  t.setState((s) => {
    s.runs = { [t.shaM]: [{ status: 'queued', event: 'workflow_dispatch' }] };
  });
  assert.match(dry(), /#8 \(CI running\)/);
  t.setState((s) => {
    s.prs[8].isDraft = true;
  });
  assert.doesNotMatch(dry(), /run CI again/);
  t.setState((s) => {
    s.prs[8].isDraft = false;
    s.prs[8].headRefOid = t.shaA; // before main was merged in
    s.runs = { [t.shaA]: [{ status: 'queued', event: 'pull_request' }] };
  });
  assert.doesNotMatch(dry(), /run CI again/);
});

test('waits: one PR, the per-tier table, and a PR that cannot be read', () => {
  const t = setup();
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  t.setState((s) => {
    Object.assign(s.prs[8], { state: 'MERGED', createdAt: ago(200), mergedAt: ago(10) });
    s.timelines = {
      8: [
        { event: 'committed', committer: { date: ago(100) } },
        { event: 'commented', created_at: ago(70), body: 'REVIEW VERDICT: APPROVE @ abcdef1' },
      ],
    };
    s.branchRuns = { '8-feature': [{ createdAt: ago(400), updatedAt: ago(5) }, { createdAt: ago(60), updatedAt: ago(40) }] };
  });
  let r = t.run('waits', '8');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#8 \(tier:m\): plan — · review 30m · merge 60m · ci 20m · owner — · runs 1/); // the older run is another PR's
  r = t.run('waits');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\| m \| 1 \| — \| 30m \(30m #8\) \| 60m \(60m #8\) \| 20m \(20m #8\) \| — \| 1\.0 \|/);
  assert.equal(t.run('waits', '7').code, 1); // still open
  assert.equal(t.run('waits', '--since', 'yesterday').code, 2);
  t.setState((s) => {
    s.failOn = ['api --paginate --slurp repos/{owner}/{repo}/issues/8/timeline'];
  });
  r = t.run('waits');
  assert.equal(r.code, 1);
  assert.match(r.out, /UNCHECKED: #8/);
});

// Who a record comes from: only accounts with write access count, whatever the comment says.
const by = (user, body, createdAt = '2027-01-01T00:00:00Z') => ({ user, body, createdAt });

test('gate: an S check record counts only from an account with write access, and the ignored one is named', () => {
  const t = setup();
  const pass = `MELON CHECK: PASS @ ${t.sha7} (changed: unit)`;
  const post = (...comments) => t.setState((s) => { s.prs[7].comments = comments; });
  // 'visitor' has read access, which is all an organization member may have too.
  t.setState((s) => { s.permissions = { visitor: 'read', helper: 'write' }; });
  post({ ...by('visitor', pass), author_association: 'MEMBER' });
  let r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /! records not counted — MELON CHECK on #7 by visitor: no write access/);
  assert.match(r.out, /✗ checks recorded for the head — run/);
  assert.equal(t.run('merge', '7', '--ledger', 'x').code, 1);

  post(by('helper', pass));
  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /not counted/);

  // Nor can a visitor hold a PR back.
  post(by('helper', pass), by('visitor', `MELON CHECK: FAIL @ ${t.sha7} (changed: unit; failed: unit)`));
  assert.equal(t.run('gate', '7').code, 0);
});

test('gate: a plan, agreement or verdict from an account without write access counts for nothing', () => {
  const t = setup();
  t.setState((s) => { s.prs[8].labels = ['tier:h']; });
  assert.equal(t.run('gate', '8').code, 0);
  const swap = (edit) => {
    const before = t.state();
    t.setState(edit);
    const r = t.run('gate', '8');
    writeFileSync(join(dirname(t.work), 'gh-state.json'), JSON.stringify(before));
    assert.equal(r.code, 1, r.out);
    return r.out;
  };
  assert.match(swap((s) => { s.issues[108].comments[0].user = 'visitor'; }), /TEST PLAN on #108 by visitor: no write access[\s\S]*✗ test plan posted/);
  assert.match(swap((s) => { s.issues[108].comments[1].user = 'visitor'; }), /PLAN AGREED on #108 by visitor: no write access[\s\S]*✗ test plan agreed/);
  assert.match(swap((s) => { s.prs[8].comments[0].user = 'visitor'; }), /REVIEW VERDICT on #8 by visitor: no write access[\s\S]*✗ reviewer approves the head — no verdict yet/);
  assert.match(swap((s) => { s.prs[8].comments[0].user = null; }), /REVIEW VERDICT on #8 by unknown: the account is gone/);
});

test('gate: access that cannot be read counts for nothing and says so; each account is looked up once', () => {
  const t = setup();
  t.setState((s) => { s.failOn = ['api repos/{owner}/{repo}/collaborators/']; });
  let r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /REVIEW VERDICT on #8 by owner: UNCHECKED, couldn't read their access \(.*error connecting/);
  assert.match(r.out, /✗ reviewer approves the head/);

  t.setState((s) => { s.failOn = []; });
  const before = t.calls().length;
  r = t.run('gate', '8');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.calls().slice(before).filter((c) => c.includes('/collaborators/')).length, 1);
});

test('gate: an app counts only when recordApps names it', () => {
  const t = setup();
  const app = { login: 'example-ci[bot]', type: 'Bot' };
  const post = () => t.setState((s) => { s.prs[7].comments = [by(app, `MELON CHECK: PASS @ ${s.prs[7].headRefOid} (changed: unit)`)]; });
  post();
  let r = t.run('gate', '7');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /by example-ci\[bot\]: an app not in recordApps/);
  withConfig(t, (cfg) => { cfg.recordApps = ['example-ci[bot]']; });
  post();
  r = t.run('gate', '7');
  assert.equal(r.code, 0, r.out);
});

test('gate: many ignored records stay one short line, and none of their text is shown', () => {
  const t = setup();
  t.setState((s) => { s.prs[7].comments = Array.from({ length: 9 }, (_, i) => by(`visitor${i}`, 'TEST PLAN\nsome text')); });
  const { out } = t.run('gate', '7');
  assert.match(out, /by visitor4: no write access; … 4 more\n/);
  assert.doesNotMatch(out, /some text/);
});

test('merge: a full check from an account without write access is no evidence where CI is not required', () => {
  const t = mWithoutRequiredCi();
  t.setState((s) => s.prs[8].comments.push(by('visitor', `MELON CHECK: PASS @ ${t.shaM} (full: unit)`)));
  t.refused(/no full check for #8 at \w{9} \(none recorded\)/);
});

test('merge: the daily log and the ledger count only records from accounts with write access', () => {
  const t = setup();
  t.setState((s) => {
    s.prs[7].state = 'MERGED';
    s.prs[7].comments = [by('visitor', `REVIEW VERDICT: CHANGES @ ${t.sha7} (4 blocking)`), by('owner', `REVIEW VERDICT: CHANGES @ ${t.sha7} (1 blocking)`)];
    s.issues[400] = { number: 400, title: 'Daily log 2020-01-01', body: '', labels: ['daily-log'], state: 'OPEN', comments: [by('visitor', '- #7 done')], updatedAt: '' };
  });
  const r = t.run('merge', '7');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /records not counted — - #7 on #400 by visitor: no write access/);
  const log = Object.values(t.state().issues).find((i) => i.labels.includes('daily-log') && i.number !== 400);
  assert.match(log.comments[0].body, /1 round, 1 finding\)/);
});

test('waits: a verdict from an account without write access is not timed', () => {
  const t = setup();
  t.setState((s) => {
    Object.assign(s.prs[8], { state: 'MERGED', mergedAt: '2026-01-01T06:00:00Z', createdAt: '2026-01-01T00:00:00Z' });
    s.timelines = { 8: [
      { event: 'committed', committer: { date: '2026-01-01T00:00:00Z' }, parents: [{}] },
      { event: 'commented', created_at: '2026-01-01T01:00:00Z', user: 'visitor', body: `REVIEW VERDICT: APPROVE @ ${t.shaA}` },
      { event: 'commented', created_at: '2026-01-01T03:00:00Z', body: `REVIEW VERDICT: APPROVE @ ${t.shaA}` },
    ] };
  });
  const r = t.run('waits', '8');
  assert.match(r.out, /review 3\.0h · merge 3\.0h/);
  assert.match(r.out, /REVIEW VERDICT on #8 by visitor: no write access/);
});

/** Only `helper`'s access can't be read; the owner's still can. */
const helperUnread = (s) => { s.permissions = { helper: 'write' }; s.failOn = ['api repos/{owner}/{repo}/collaborators/helper/']; };
const tryAgain = /couldn't read their access \(.*It could change the result: try again/;

test('gate: a record whose author cannot be read stops it when it could change the result, and only then', () => {
  const t = setup();
  const gate = (n, ...comments) => {
    t.setState((s) => { helperUnread(s); s.prs[n].comments = comments; });
    return t.run('gate', n);
  };
  const stopped = (r) => {
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ every deciding record's author read — /);
    assert.match(r.out, tryAgain);
  };
  const passed = (r) => assert.equal(r.code, 0, r.out);
  const verdict = (v) => `REVIEW VERDICT: ${v} @ ${t.shaA}`;
  const check = (v, mode = 'changed: unit') => `MELON CHECK: ${v} @ ${t.sha7} (${mode})`;

  stopped(gate('8', by('owner', verdict('APPROVE')), by('helper', verdict('CHANGES'))));
  stopped(gate('8', by('helper', verdict('APPROVE'))));
  // Each unread record is weighed alone: a later approval can't hide the objection before it.
  stopped(gate('8', by('owner', verdict('APPROVE')), by('helper', verdict('CHANGES')), by('helper', verdict('APPROVE'))));
  passed(gate('8', by('helper', verdict('CHANGES')), by('owner', verdict('APPROVE'))));
  passed(gate('8', by('owner', verdict('APPROVE')), by('helper', verdict('APPROVE'))));

  stopped(gate('7', by('owner', check('PASS')), by('helper', check('FAIL'))));
  stopped(gate('7', by('owner', check('PASS')), by('helper', check('PASS', 'changed: unit; not run: db'))));
  passed(gate('7', by('helper', check('FAIL')), by('owner', check('PASS'))));
  assert.equal(t.state().prs[7].state, 'OPEN');

  t.setState((s) => { s.prs[7].comments = [by('owner', check('PASS')), by('helper', check('FAIL'))]; });
  assert.equal(t.run('merge', '7', '--ledger', 'x').code, 1);
  assert.equal(t.state().prs[7].state, 'OPEN');

  // Read again, the objection counts; from a confirmed outsider it doesn't.
  t.setState((s) => { s.failOn = []; });
  assert.match(t.run('gate', '7').out, /✗ checks recorded for the head — FAIL/);
  t.setState((s) => { s.permissions = { helper: 'read' }; });
  passed(t.run('gate', '7'));
});

test('gate: a test plan whose author cannot be read asks to try again', () => {
  const t = setup();
  t.setState((s) => { helperUnread(s); s.issues[108].comments[0].user = 'helper'; });
  const r = t.run('gate', '8');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /author read — TEST PLAN on #108 by helper: /);
  assert.match(r.out, tryAgain);
});

test('gate: an account GitHub does not know is no access, not a failed read', () => {
  const t = setup();
  t.setState((s) => { s.permissions = { helper: null }; s.prs[8].comments.push(by('helper', `REVIEW VERDICT: CHANGES @ ${t.shaA}`)); });
  const r = t.run('gate', '8');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /by helper: the account is gone/);
});

test('gate: an access lookup that hangs is a failed one', () => {
  const t = setup();
  t.setState((s) => {
    s.onCall = { 'api repos/{owner}/{repo}/collaborators/helper/': 'exec sleep 20 2>/dev/null' };
    s.prs[8].comments.push(by('helper', `REVIEW VERDICT: CHANGES @ ${t.shaA}`));
  });
  const from = Date.now();
  const r = t.run('gate', '8');
  assert.ok(Date.now() - from < 18_000, 'did not wait for it');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, tryAgain);
});

test('merge: a full check whose author cannot be read asks to try again where CI is not required', () => {
  const t = mWithoutRequiredCi();
  t.setState(helperUnread);
  t.record(`MELON CHECK: PASS @ ${t.shaM} (full: unit)`);
  t.setState((s) => s.prs[8].comments.push(by('helper', `MELON CHECK: FAIL @ ${t.shaM} (full: unit; failed: unit)`)));
  t.refused(tryAgain);
});

test('merge: run again, it logs nothing while the author of an existing line cannot be read', () => {
  const t = setup();
  t.setState((s) => {
    helperUnread(s);
    s.prs[7].state = 'MERGED';
    s.issues[400] = { number: 400, title: 'Daily log 2020-01-01', body: '', labels: ['daily-log'], state: 'OPEN', comments: [by('helper', '- #7 done')], updatedAt: '' };
  });
  let r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /#7 not logged: - #7 on #400 by helper: /);
  assert.match(r.out, tryAgain);
  assert.deepEqual(Object.values(t.state().issues).filter((i) => i.labels.includes('daily-log')).map((i) => i.comments.length), [1]);

  t.setState((s) => { s.failOn = []; });
  r = t.run('merge', '7', '--ledger', 'x');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Already logged on #400/);
});

test('ledger: rounds are unknown while the author of a verdict cannot be read', () => {
  const t = setup();
  t.setState((s) => { helperUnread(s); s.prs[8].comments.push(by('helper', `REVIEW VERDICT: CHANGES @ ${t.shaA} (2 blocking)`)); });
  assert.match(t.run('ledger', '8', '--line').out, /, rounds and findings unknown$/m);
});

test('gate: a marker counts at the start of a comment', () => {
  const t = setup();
  t.setState((s) => { s.prs[7].comments = [by('owner', `Notes\n\nMELON CHECK: PASS @ ${t.sha7} (changed: unit)`)]; });
  assert.match(t.run('gate', '7').out, /✗ checks recorded for the head — run/);
  t.setState((s) => { s.issues[108].comments[0].body = `Notes\n${s.issues[108].comments[0].body}`; });
  assert.match(t.run('gate', '8').out, /✗ test plan posted/);
});
