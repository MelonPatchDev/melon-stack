import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { attribute, collect, collectAll, countBlocking, encodeProjectDir, forPr, inputEquivalent, period, readWeight, summarize } from '../lib/ledger.mjs';
import { tempDir } from './temp.mjs';

const call = (id, u, extra = {}) =>
  JSON.stringify({ type: 'assistant', gitBranch: 'main', timestamp: 't', message: { id, model: 'm', usage: u }, ...extra });

test('summarize de-duplicates calls by message id and splits cache writes', () => {
  const u = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5, cache_creation: { ephemeral_1h_input_tokens: 40 } };
  const text = [call('a', u), call('a', u), call('b', { ...u, cache_read_input_tokens: 3000 }), '{"type":"user"}', 'not json'].join('\n');
  const s = summarize(text);
  assert.equal(s.calls, 2);
  assert.equal(s.read, 4000);
  assert.equal(s.write1h, 80);
  assert.equal(s.write5m, 120);
  assert.equal(s.peak, 3110);
  // 20 input + 120*1.25 + 80*2 + 10 output*5 + 4000*0.1 (a model with no listed read rate)
  assert.equal(inputEquivalent(s), 20 + 150 + 160 + 50 + 400);
});

test('cache reads are weighted by the model of each call', () => {
  for (const [model, w] of [
    ['claude-opus-5-6', 0.05], ['claude-sonnet-5-5', 0.05], ['claude-opus-5-6[1m]', 0.05], ['us.anthropic.claude-opus-5-6', 0.05],
    ['claude-fable-5-2', 0.025], ['claude-fable-5', 0.1], ['claude-opus-5', 0.1], ['claude-opus-4-8', 0.1], ['claude-haiku-5-5', 0.1], [undefined, 0.1],
  ]) assert.equal(readWeight(model), w, model);
  const on = (id, model, gitBranch) =>
    JSON.stringify({ type: 'assistant', gitBranch, timestamp: 't', message: { id, model, usage: { input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 0 } } });
  const s = { description: '', issues: [], ...summarize([on('a', 'claude-opus-5-6', '12-x'), on('b', 'claude-opus-5', '12-x'), on('c', 'claude-opus-5', 'main')].join('\n')) };
  assert.equal(inputEquivalent(s), 250);
  assert.equal(inputEquivalent(forPr([s], { issues: [12], branch: '12-x' })[0]), 150);
});

test('attribute: subagent descriptions, then branch names', () => {
  assert.deepEqual(attribute({ description: 'reviewer #127' }), { issues: [127], role: 'reviewer' });
  assert.deepEqual(attribute({ description: 'interrogate #127' }), { issues: [127], role: 'interrogate' });
  // A leading "<role> #<n>" wins over a keyword later in the name ("fix" reads as builder).
  assert.deepEqual(attribute({ description: 'reviewer #12: re-review the fix' }), { issues: [12], role: 'reviewer' });
  assert.deepEqual(attribute({ description: 'Builder #12 (resume)' }), { issues: [12], role: 'builder' });
  assert.deepEqual(attribute({ description: 'Build issue 87 redesign' }), { issues: [87], role: 'builder' });
  assert.deepEqual(attribute({ description: 'Cold review of milestone issues' }), { issues: [], role: 'reviewer' });
  assert.deepEqual(attribute({ description: 'Research hosting stack options' }), { issues: [], role: 'other' });
  assert.deepEqual(attribute({ branches: ['main', '132-bond-wording'] }), { issues: [132], role: 'builder' });
  assert.deepEqual(attribute({ branches: ['main'], skills: ['grilling', 'melon-mode'] }), { issues: [], role: 'design' });
  assert.deepEqual(attribute({ branches: ['main'], skills: ['melon-mode'] }), { issues: [], role: 'orchestrator' });
  assert.deepEqual(attribute({ branches: ['132-x'], skills: ['melon-concept'] }), { issues: [132], role: 'builder' });
  assert.deepEqual(attribute({ branches: ['main'] }), { issues: [], role: 'session' });
});

test('collect finds sessions and subagents for the repo and its worktrees only', () => {
  const root = tempDir('ledger-');
  const repo = '/home/u/dev/app';
  const u = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
  const mk = (dir, file, lines) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, file), lines.join('\n'));
  };
  mk(encodeProjectDir(repo), 's1.jsonl', [call('x', u, { gitBranch: '12-fix' })]);
  mk(join(encodeProjectDir(repo), 's1', 'subagents'), 'agent-a.jsonl', [call('y', u), call('z', u)]);
  writeFileSync(join(root, encodeProjectDir(repo), 's1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ description: 'reviewer #12' }));
  mk(encodeProjectDir(`${repo}/.claude/worktrees/agent-1`), 's2.jsonl', [call('w', u, { gitBranch: '13-x' })]);
  mk(encodeProjectDir('/home/u/dev/other'), 's3.jsonl', [call('v', u, { gitBranch: '12-fix' })]);
  const found = collect(repo, root).map((t) => `${t.role}:${t.issues.join(',')}:${t.calls}`).sort();
  assert.deepEqual(found, ['builder:12:1', 'builder:13:1', 'reviewer:12:2']);
});

test('encodeProjectDir matches Claude Code: every non-alphanumeric becomes "-"', () => {
  assert.equal(encodeProjectDir('/Volumes/2tb_crucial_p510/dev/melon-stack'), '-Volumes-2tb-crucial-p510-dev-melon-stack');
  assert.equal(encodeProjectDir('/Users/a/My Repo/.claude/worktrees/x'), '-Users-a-My-Repo--claude-worktrees-x');
  // Literal folder names, as Claude Code writes them, for a repo path with "_" and "."
  const root = tempDir('ledger-');
  const u = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
  mkdirSync(join(root, '-Volumes-2tb-ssd-my-app'), { recursive: true });
  writeFileSync(join(root, '-Volumes-2tb-ssd-my-app', 's1.jsonl'), call('x', u, { gitBranch: '12-fix' }));
  assert.deepEqual(collect('/Volumes/2tb_ssd/my.app', root).map((t) => t.issues.join(',')), ['12']);
});

test('countBlocking counts bullets under Blocking, not "none"', () => {
  assert.equal(countBlocking('REVIEW VERDICT: CHANGES @ abc\n\nBlocking (each with proof):\n- a · proof x\n- b · proof y\n\nNotes:\n- n'), 2);
  assert.equal(countBlocking('Blocking:\n- none\n'), 0);
  assert.equal(countBlocking('no section'), 0);
});

test('countBlocking: the marker\'s stated count wins; otherwise any common list formatting counts', () => {
  assert.equal(countBlocking('REVIEW VERDICT: CHANGES @ abc (2 blocking)\n\nBlocking:\n- a\n'), 2);
  const v = 'REVIEW VERDICT: CHANGES @ abc\n\n';
  assert.equal(countBlocking(`${v}**Blocking**\n- a · proof\n`), 1);
  assert.equal(countBlocking(`${v}### Blocking\n- a\n  - detail\n- b\n`), 2);
  assert.equal(countBlocking(`${v}Blocking:\n\n1. a\n2. b\n\nNotes:\n- n\n`), 2);
  assert.equal(countBlocking(`${v}Blocking:\n- a, with a wrapped\n  second line\n**Notes**\n- n\n`), 1);
});

test('summarize keeps per-branch totals and the latest context size', () => {
  const u = (read) => ({ input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 1 });
  const s = summarize([call('a', u(100), { gitBranch: 'main' }), call('b', u(900), { gitBranch: '12-fix' }), call('c', u(400), { gitBranch: 'main' })].join('\n'));
  assert.equal(s.ctx, 401);
  assert.equal(s.peak, 901);
  assert.equal(s.byBranch.get('main').calls, 2);
  assert.equal(s.byBranch.get('12-fix').read, 900);
});

test('forPr charges a long session only for its calls on the PR\'s branch; named agents whole', () => {
  const u = (read) => ({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 0 });
  const session = { description: '', ...summarize([call('a', u(1000), { gitBranch: 'main' }), call('b', u(50), { gitBranch: '12-fix' }), call('c', u(2000), { gitBranch: '13-y' })].join('\n')) };
  Object.assign(session, attribute({ branches: [...session.branches] }));
  const reviewer = { description: 'reviewer #12', ...summarize(call('d', u(70), { gitBranch: 'main' })) };
  Object.assign(reviewer, attribute({ description: reviewer.description }));
  const other = { description: 'builder #13', ...summarize(call('e', u(80), { gitBranch: '12-fix' })) };
  Object.assign(other, attribute({ description: other.description }));
  const got = forPr([session, reviewer, other], { issues: [12], branch: '12-fix' });
  assert.deepEqual(got.map((t) => [t.role, t.calls, t.read]), [['builder', 1, 50], ['reviewer', 1, 70]]);

  const p = period([{ ...session, first: '2026-03-01T00:00Z' }], { since: '2026-03-01' });
  assert.deepEqual(p.attributed.map((t) => t.read), [2050]);
  assert.deepEqual(p.overhead.map((t) => [t.role, t.read]), [['session', 1000]]);
});

test('period splits attributed work from overhead; forPr matches issues or branch', () => {
  const t = (first, issues, branch = 'main') => ({ first, issues, branches: new Set([branch]), input: 10, write5m: 0, write1h: 0, read: 0 });
  const all = [t('2026-03-01T10:00Z', [5]), t('2026-03-02T09:00Z', []), t('2026-02-01T00:00Z', []), t('2026-03-03T00:00Z', [], '6-x')];
  const p = period(all, { since: '2026-03-01' });
  assert.equal(p.attributed.length, 1);
  assert.equal(p.overhead.length, 2);
  assert.equal(forPr(all, { issues: [5], branch: '6-x' }).length, 2);
});

test('summarize records the skills a session ran, by tool call or slash command', () => {
  const text = [
    JSON.stringify({ type: 'user', message: { content: '<command-name>/melon-stack:melon-concept</command-name>' } }),
    JSON.stringify({ type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'grilling' } }], usage: { input_tokens: 1 } } }),
  ].join('\n');
  assert.deepEqual([...summarize(text).skills].sort(), ['grilling', 'melon-concept']);
});

/**
 * A parent workspace holding two repos, `app` (with a worktree outside it, on 12-fix) and `other`,
 * and a transcript folder. `session(file, calls)` writes one from the workspace folder; a call is
 * [id, tool input] or [id, tool input, { cwd, gitBranch }].
 */
function workspace() {
  const ws = realpathSync(tempDir('ledger-ws-'));
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: join(ws, dir) });
  for (const [dir, slug] of [['app', 'acme/app'], ['other', 'acme/other']]) {
    mkdirSync(join(ws, dir));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
    git(dir, 'remote', 'add', 'origin', `https://github.com/${slug}.git`);
  }
  git('app', 'worktree', 'add', '-q', '-b', '12-fix', join(ws, 'trees', 'fix'));
  const projects = join(ws, 'projects');
  const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
  const session = (file, calls, description) => {
    const path = join(projects, file);
    mkdirSync(dirname(path), { recursive: true });
    const line = ([id, input, extra]) => JSON.stringify({ type: 'assistant', cwd: ws, gitBranch: '', timestamp: '2026-03-01T00:00Z', message: { id, usage, content: input ? [{ type: 'tool_use', name: 'T', input }] : [{ type: 'text', text: 'ok' }] }, ...extra });
    writeFileSync(path, calls.map(line).join('\n'));
    if (description) writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ description }));
  };
  return { ws, git, projects, session, collect: (repo = 'app') => collect(join(ws, repo), projects), all: () => collectAll(join(ws, 'app'), projects) };
}
const branches = (t) => Object.fromEntries([...t.byBranch].map(([b, c]) => [b, c.calls]));

test('collect: a session started in a parent folder counts for the calls that worked on this repo, on the worktree\'s branch', () => {
  const w = workspace();
  w.session('-ws/s1.jsonl', [
    ['a', null], // before the first sign: goes with it
    ['b', { command: `cd ${w.ws}/trees/fix && npm test` }],
    ['c', null],
    ['d', { file_path: `${w.ws}/other/a.js` }],
    ['e', null],
    ['f', { command: 'gh pr view 3 -R acme/app' }],
    ['g', { command: 'gh pr view 3 --repo acme/other' }],
    ['h', { command: `ls ${w.ws}/app-two /usr/bin`, content: `${w.ws}/app/x` }], // no sign: stays with other
  ]);
  w.session('-ws/s2.jsonl', [['i', { command: `cd ${w.ws}/other && ls` }], ['j', null]]);
  w.session('-ws/s3.jsonl', [['k', null]]);
  const found = w.collect();
  assert.deepEqual(found.map((t) => [t.file, branches(t)]), [['-ws/s1.jsonl', { '12-fix': 3, '': 1 }]]);
  assert.equal(forPr(found, { issues: [12], branch: '12-fix' })[0].calls, 3);
});

test('collect: another repo whose folder name starts the same, or whose branch has the same number, is not this one', () => {
  const w = workspace();
  mkdirSync(join(w.ws, 'app-two'));
  w.git('app-two', 'init', '-q');
  w.session(join(encodeProjectDir(join(w.ws, 'app-two')), 's1.jsonl'), [['a', null, { cwd: join(w.ws, 'app-two'), gitBranch: '12-x' }]]);
  w.session('-o/s2.jsonl', [['b', { command: `cat ${w.ws}/app/README.md` }, { cwd: join(w.ws, 'other'), gitBranch: '12-x' }], ['c', null, { cwd: join(w.ws, 'other'), gitBranch: '12-x' }]]);
  assert.deepEqual(w.collect().map(branches), [{ '': 1 }]);
});

test('collect: an agent named for an issue counts whole in the repo it mostly worked on, and not in another', () => {
  const w = workspace();
  const [app, other] = [{ command: `cd ${w.ws}/app && ls` }, { command: `cd ${w.ws}/other && ls` }];
  w.session('-ws/s/subagents/agent-1.jsonl', [['a', app], ['b', app], ['c', other]], 'builder #12');
  w.session('-ws/s/subagents/agent-2.jsonl', [['d', other], ['e', other], ['f', app]], 'builder #12');
  assert.deepEqual(w.collect().map((t) => [t.role, t.calls]), [['builder', 3]]);
});

test('collect: a call copied into a resumed session or a fork is counted once', () => {
  const w = workspace();
  const at = { command: `cd ${w.ws}/app && ls` };
  w.session('-ws/s/subagents/agent-1.jsonl', [['a', at], ['b', at], ['c', at]], 'reviewer #12');
  w.session('-ws/s.jsonl', [['a', at], ['b', at]]);
  assert.deepEqual(w.collect().map((t) => [t.role, t.calls]), [['session', 2], ['reviewer', 1]]);
});

test('collect: work in a worktree that has been removed since still counts, on its branch', () => {
  const w = workspace();
  w.session('-ws/s.jsonl', [['a', { command: `cd ${w.ws}/app && git worktree add -b 13-gone ../trees/gone origin/main` }]]);
  w.session('-ws/s/subagents/agent-1.jsonl', [['b', { command: `cd ${w.ws}/trees/gone && npm test` }], ['c', null]]);
  assert.deepEqual(w.collect().map(branches), [{ '': 1 }, { '13-gone': 2 }]);
});

test('collect: lines longer than a read, and characters split between two reads, are read whole', () => {
  const w = workspace();
  const long = '\u00e9'.repeat(1_500_000);
  w.session('-ws/s.jsonl', [['a', { command: `cd ${w.ws}/app # ${long}` }], ['b', { command: `cd ${w.ws}/other` }], ['c', { command: `cd ${w.ws}/app` }]]);
  assert.equal(w.collect()[0].calls, 2);
});

/** Calls counted for `app` and for `other`, by call id totals. */
const split = (w) => ['app', 'other'].map((repo) => w.collect(repo).reduce((n, t) => n + t.calls, 0));

test('collect: a call that names two repos counts in one, and so do the calls after it', () => {
  const both = workspace();
  both.session('-ws/s.jsonl', [['a', { prompt: `Work in ${both.ws}/other. Do not touch ${both.ws}/app.` }], ['b', null]]);
  assert.deepEqual(split(both), [0, 2]);

  // Where a command runs outweighs what it mentions, whichever comes first.
  const runs = workspace();
  runs.session('-ws/s.jsonl', [['a', { command: `X=${runs.ws}/other/x; cd ${runs.ws}/app && cat ${runs.ws}/other/y` }], ['b', null]]);
  assert.deepEqual(split(runs), [2, 0]);
});

test('collect: a mention does not move the calls after it', () => {
  const w = workspace();
  w.session('-ws/s.jsonl', [['a', { command: `cd ${w.ws}/other && ls` }], ['b', { command: 'echo https://github.com/acme/app/issues/3' }], ['c', null], ['d', null]]);
  assert.deepEqual(split(w), [1, 3]);
});

test('collect: an agent split evenly between two repos counts whole in the one it started in', () => {
  const w = workspace();
  const [app, other] = [{ command: `cd ${w.ws}/app && ls` }, { command: `cd ${w.ws}/other && ls` }];
  w.session('-ws/s/subagents/agent-1.jsonl', [['a', app], ['b', other], ['c', app], ['d', other]], 'builder #12');
  assert.deepEqual(split(w), [4, 0]);
});

test('collect: relative paths are resolved against the folder the session is in', () => {
  for (const input of [
    { command: 'cd trees/fix && npm test' },
    { command: 'cd trees && cd ./fix && npm test' },
    { command: 'cd "trees/fix" && npm test' },
    { command: 'git -C trees/fix status' },
    { command: 'npm --prefix trees/fix test' },
    { file_path: 'trees/fix/a.js' },
  ]) {
    const w = workspace();
    w.session('-ws/s.jsonl', [['a', input], ['b', null]]);
    assert.deepEqual(w.collect().map(branches), [{ '12-fix': 2 }], JSON.stringify(input));
  }
});

test('collect: a relative path inside the checkout the session is in keeps its recorded branch', () => {
  const w = workspace();
  w.session('-ws-app/s.jsonl', [['a', { command: 'cd src && ls' }, { cwd: join(w.ws, 'app'), gitBranch: '13-here' }], ['b', { command: `grep -C 3 x ${w.ws}/trees/fix/a.js` }, { cwd: join(w.ws, 'app'), gitBranch: '13-here' }]]);
  assert.deepEqual(w.collect().map(branches), [{ '13-here': 1, '12-fix': 1 }]);
});

test('collectAll: work that cannot be placed, and files that cannot be read, are listed', () => {
  const w = workspace();
  const [app, other] = [{ command: `cd ${w.ws}/app && ls` }, { command: `cd ${w.ws}/other && ls` }];
  w.session('-ws/s/subagents/agent-1.jsonl', [['a', { command: 'cd "$DIR" && npm test' }], ['b', null]], 'builder #12');
  w.session('-ws/s/subagents/agent-2.jsonl', [['c', app], ['d', other], ['e', other]], 'builder #13');
  w.session('-ws/s/subagents/agent-3.jsonl', [['f', other]], 'builder #14');
  w.session('-ws/s/subagents/agent-4.jsonl', [['g', app]], 'builder #15');
  writeFileSync(join(w.projects, '-ws/s/subagents/agent-4.meta.json'), '');
  symlinkSync(join(w.ws, 'gone'), join(w.projects, 'dangling'));
  const { transcripts, unplaced, unread } = w.all();
  assert.deepEqual(unplaced.map((t) => [t.description, t.calls, t.here]), [['builder #12', 2, 0], ['builder #13', 3, 1]]);
  assert.deepEqual(transcripts.map((t) => t.calls), [1]);
  assert.deepEqual(unread.map((p) => p.slice(w.projects.length + 1)).sort(), ['-ws/s/subagents/agent-4.meta.json', 'dangling']);
});
