// The plugin's Claude Code hooks (hooks/hooks.json and its one adapter, hooks/melon-hook.mjs), fed
// the host's stdin JSON as Claude Code sends it, against a real git repo and the fake `gh`.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..');
const HOOK = join(ROOT, 'hooks', 'melon-hook.mjs');
const HOOKS_JSON = JSON.parse(readFileSync(join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
const CARD = readFileSync(join(ROOT, 'skills', 'melon-mode', 'cards', 'orchestrator.md'), 'utf8').trim();
const FAKE = join(here, 'fake-gh');

const issue = (number, labels, body) => ({ number, title: `Issue ${number}`, body, labels, state: 'OPEN', comments: [], updatedAt: new Date().toISOString() });
const pr = (number, extra) => ({ number, title: `PR ${number}`, body: '', labels: ['tier:s'], headRefName: `${number}-x`, isDraft: false, state: 'OPEN', comments: [], updatedAt: new Date().toISOString(), ...extra });

function setup() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'melon-hooks-')));
  const env = {
    ...process.env,
    HOME: tmp,
    PATH: `${FAKE}:${process.env.PATH}`,
    FAKE_GH_STATE: join(tmp, 'gh-state.json'),
    FAKE_GH_LOG: join(tmp, 'gh-log.jsonl'),
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  delete env.MELON_HOOK_DUMP;
  const work = join(tmp, 'work');
  mkdirSync(join(work, 'src'), { recursive: true });
  const g = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(
    join(work, 'melon.config.json'),
    JSON.stringify({ tiers: { h: ['core/**'] }, hotspots: [{ name: 'core-api', paths: ['core/**'] }], context: { limit: 5000 } }),
  );
  writeFileSync(join(work, 'src', 'a.js'), 'x\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const outside = join(tmp, 'outside');
  mkdirSync(outside);
  writeFileSync(
    env.FAKE_GH_STATE,
    JSON.stringify({
      prs: { 50: pr(50, { body: 'Closes #99', labels: ['tier:h'] }) },
      files: { 50: [{ filename: 'core/y.js', status: 'modified', additions: 1, deletions: 0, patch: '' }] },
      issues: {
        1: issue(1, ['tier:s', 'status:ready'], '**Owned paths:** `src/a.js`'),
        2: issue(2, ['tier:s'], '**Owned paths:** `core/x.js`'),
        3: issue(3, ['tier:h', 'status:building'], '**Owned paths:** `core/z.js`'),
        99: issue(99, ['tier:h'], '**Owned paths:** `core/**`'),
      },
      labels: [],
    }),
  );
  writeFileSync(env.FAKE_GH_LOG, '');
  // Claude Code's transcripts: the main session's file, and the subagent's own beside it.
  const projects = join(tmp, 'projects', '-x-work');
  const sub = join(projects, 'S1', 'subagents');
  mkdirSync(sub, { recursive: true });
  const call = (id, read) => JSON.stringify({ type: 'assistant', timestamp: `2026-01-01T00:00:0${id}Z`, message: { id: `m${id}`, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: 1 } } });
  const mainTranscript = join(projects, 'S1.jsonl');
  writeFileSync(mainTranscript, call(1, 100));
  const agentTranscript = (read) => writeFileSync(join(sub, 'agent-abc.jsonl'), [call(1, 100), call(2, read)].join('\n'));
  agentTranscript(1000);

  /** Run one hook mode with the host's JSON on stdin; the process runs from `outside`, not the repo. */
  const hook = (mode, input, stdin = JSON.stringify({ cwd: work, ...input })) => {
    const r = spawnSync(process.execPath, [HOOK, mode], { cwd: outside, env, input: stdin, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const calls = () => readFileSync(env.FAKE_GH_LOG, 'utf8').split('\n').filter(Boolean);
  const setState = (fn) => {
    const s = JSON.parse(readFileSync(env.FAKE_GH_STATE, 'utf8'));
    fn(s);
    writeFileSync(env.FAKE_GH_STATE, JSON.stringify(s));
  };
  return { tmp, work, outside, g, hook, calls, setState, mainTranscript, agentTranscript, sub };
}

const agent = (subagent_type, description) => ({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type, description, prompt: 'p' } });
const handler = (event) => HOOKS_JSON.hooks[event];

test('hooks.json: three events, one adapter, the launch hook fails closed', () => {
  assert.deepEqual(Object.keys(HOOKS_JSON.hooks).sort(), ['PostToolUse', 'PreToolUse', 'SessionStart']);
  assert.equal(typeof HOOKS_JSON.description, 'string');
  const [pre] = handler('PreToolUse');
  const [post] = handler('PostToolUse');
  const [start] = handler('SessionStart');
  assert.equal(pre.matcher, 'Agent');
  assert.equal(post.matcher, 'Bash');
  for (const [entry, mode] of [[pre, 'launch'], [post, 'commit'], [start, 'session']]) {
    assert.equal(entry.hooks.length, 1);
    const h = entry.hooks[0];
    assert.equal(h.type, 'command');
    // Shell form, the plugin root quoted, the one script, which exists beside cli/.
    assert.equal(h.command, `node "\${CLAUDE_PLUGIN_ROOT}/hooks/melon-hook.mjs" ${mode}`);
    assert.ok(existsSync(join(ROOT, 'hooks', 'melon-hook.mjs')) && existsSync(join(ROOT, 'cli', 'melon.mjs')));
  }
  assert.equal(pre.hooks[0].onFailure, 'block');
  assert.equal(pre.hooks[0].timeout, 60);
  assert.equal(post.hooks[0].if, 'Bash(git *)'); // `git -C <dir> commit` too; the script filters
  assert.equal(post.hooks[0].onFailure, undefined);
  assert.equal(start.hooks[0].onFailure, undefined);
});

test('hooks.json: SessionStart fires on resume and compact only', () => {
  const { matcher } = handler('SessionStart')[0];
  // An exact-string list (letters and "|" only), as the host reads it.
  assert.match(matcher, /^[a-z|]+$/);
  const fires = (source) => matcher.split('|').includes(source);
  assert.deepEqual(['startup', 'resume', 'clear', 'compact', 'fork'].filter(fires), ['resume', 'compact']);
});

test('launch hook: a builder or reviewer the launch check passes goes ahead silently, from the input cwd', () => {
  const t = setup();
  let r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #1'));
  assert.deepEqual(r, { code: 0, out: '', err: '' });
  assert.ok(t.calls().some((c) => c.includes('"issue","view","1"')), 'ran melon launch 1 --check in the repo');
  t.setState((s) => {
    s.issues[1].labels = ['tier:m'];
  });
  r = t.hook('launch', agent('melon-stack:melon-reviewer', 'reviewer #1'));
  assert.deepEqual(r, { code: 0, out: '', err: '' });
});

test('launch hook: a refusal blocks with exit 2 and launch\'s own message, fix included', () => {
  const t = setup();
  let r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #2'));
  assert.equal(r.code, 2);
  assert.match(r.err, /#2: label says s, paths say h \(core\/x\.js\)\. Raise the label: gh issue edit 2 --remove-label tier:s --add-label tier:h/);
  r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #3'));
  assert.equal(r.code, 2);
  assert.match(r.err, /#50 holds core-api: merge #50 first/);
  t.setState((s) => {
    s.issues[1].labels = ['tier:s'];
  });
  r = t.hook('launch', agent('melon-stack:melon-reviewer', 'reviewer #1'));
  assert.equal(r.code, 2);
  assert.match(r.err, /S has no reviewer/);
});

test('launch hook: a failing gh is UNCHECKED and blocks, never a pass', () => {
  const t = setup();
  t.setState((s) => {
    s.failOn = ['issue view'];
  });
  const r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #1'));
  assert.equal(r.code, 2);
  assert.match(r.err, /UNCHECKED issue: .*error connecting to api\.github\.com.*Not a pass/);
});

test('launch hook: a missing, numberless or wrong-role description blocks with the expected name and no gh call', () => {
  const t = setup();
  const cases = [
    ['melon-stack:melon-builder', undefined, /needs the description "builder #<issue>" \(got ""\)/],
    ['melon-stack:melon-builder', 'build the thing', /needs the description "builder #<issue>"/],
    ['melon-stack:melon-builder', 'reviewer #1', /a melon-stack:melon-builder needs the description "builder #1".*melon launch 1 --role builder/],
    ['melon-stack:melon-reviewer', 'builder #1', /needs the description "reviewer #1"/],
    ['melon-stack:melon-builder', 'builder #1 and #2', /needs the description "builder #<issue>"/],
  ];
  for (const [type, description, want] of cases) {
    const r = t.hook('launch', agent(type, description));
    assert.equal(r.code, 2, description);
    assert.match(r.err, want);
  }
  assert.deepEqual(t.calls(), []);
  // The ledger's naming rule: extra words are fine.
  assert.equal(t.hook('launch', agent('melon-stack:melon-builder', 'builder #1 (resume)')).code, 0);
});

test('launch hook: other agent types pass silently with no gh call', () => {
  const t = setup();
  for (const type of ['Explore', 'general-purpose', undefined, 'fork', 'melon-builder', 'other-plugin:melon-builder']) {
    assert.deepEqual(t.hook('launch', agent(type, 'builder #1')), { code: 0, out: '', err: '' }, String(type));
  }
  assert.deepEqual(t.calls(), []);
});

test('outside a melon repo: commit and session are silent; launch blocks a melon agent as UNCHECKED', () => {
  const t = setup();
  const away = { cwd: t.outside };
  assert.deepEqual(t.hook('launch', { ...agent('Explore', 'x'), ...away }), { code: 0, out: '', err: '' });
  const r = t.hook('launch', { ...agent('melon-stack:melon-builder', 'builder #1'), ...away });
  assert.equal(r.code, 2);
  assert.equal(r.err, `UNCHECKED: no melon.config.json at or above ${t.outside}; cd into the repo, then launch\n`);
  const builderCommit = { agent_type: 'melon-stack:melon-builder', agent_id: 'missing', transcript_path: t.mainTranscript, tool_input: { command: 'git commit -m x' } };
  assert.deepEqual(t.hook('commit', { ...builderCommit, ...away }), { code: 0, out: '', err: '' });
  assert.deepEqual(t.hook('session', { source: 'resume', ...away }), { code: 0, out: '', err: '' });
  assert.deepEqual(t.calls(), []);
});

test('launch hook fails closed: bad stdin, a broken config, a crashing launch', () => {
  const t = setup();
  for (const stdin of ['', 'not json']) {
    const r = t.hook('launch', null, stdin);
    assert.equal(r.code, 2);
    assert.match(r.err, /UNCHECKED: the hook input isn't JSON/);
  }
  writeFileSync(join(t.work, 'melon.config.json'), '{ broken');
  const r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #1'));
  assert.equal(r.code, 2);
  assert.match(r.err, /JSON/);
  assert.notEqual(r.err.trim(), '');
});

test('commit hook: the builder\'s own transcript under the repo\'s context.limit is silent; over it, exit 2 with the hand-back line', () => {
  const t = setup();
  const input = { agent_type: 'melon-stack:melon-builder', agent_id: 'abc', session_id: 'S1', transcript_path: t.mainTranscript, tool_input: { command: 'npm test && git commit -m x' } };
  assert.deepEqual(t.hook('commit', input), { code: 0, out: '', err: '' });
  t.agentTranscript(9000); // config context.limit is 5000; no --limit anywhere
  const r = t.hook('commit', input);
  assert.equal(r.code, 2);
  assert.match(r.err, /^context: 9k context now \(peak 9k, 2 calls\) — over 5k: hand back at this milestone \(pickup-and-pause playbook, Pause\)\n$/);
  assert.equal(r.out, '');
});

test('commit hook: silent for non-builders and for commands with no git commit, without reading the transcript', () => {
  const t = setup();
  t.agentTranscript(9000); // over the limit: any read would speak
  const base = { agent_id: 'abc', session_id: 'S1', transcript_path: t.mainTranscript, tool_input: { command: 'git commit -m x' } };
  for (const agent_type of [undefined, 'melon-stack:melon-reviewer', 'Explore', 'melon-builder']) {
    assert.deepEqual(t.hook('commit', { ...base, agent_type }), { code: 0, out: '', err: '' }, String(agent_type));
  }
  // The `if` filter runs the hook anyway on $(), backticks and $VAR: the script checks itself.
  for (const command of ['echo $(date)', 'echo `date`', 'git status', 'git commit-tree abc -m x', 'git -C x commit-graph write', 'git merge --no-commit x', 'git log --commit-header']) {
    const r = t.hook('commit', { ...base, agent_type: 'melon-stack:melon-builder', agent_id: 'gone', tool_input: { command } });
    assert.deepEqual(r, { code: 0, out: '', err: '' }, command);
  }
  // Any standalone `commit` fires: shell isn't parsed, so every git form is caught (over-firing is a silent check).
  for (const command of ['git -C "a b" commit -m x', 'git -c "user.name=A B" commit -m x', 'GIT_X="A B" git commit -m x', 'git --git-dir .git commit -m x', 'git --git-dir=/a/.git commit -m x', '/usr/bin/git commit -m x', 'command git commit -m x', 'env GIT_X=1 git commit -m x', 'git commit -m x', 'git -C x commit -m y', 'cd /x && git commit -qm y', 'FOO=1 git -C sub commit --amend', 'npm test; git commit -m x', '(git add . && git commit -m z)']) {
    assert.equal(t.hook('commit', { ...base, agent_type: 'melon-stack:melon-builder', tool_input: { command } }).code, 2, command);
  }
});

test('commit hook: finds the own transcript from either transcript_path, with or without the agent- prefix', () => {
  const t = setup();
  t.agentTranscript(9000);
  const own = join(t.sub, 'agent-abc.jsonl');
  for (const [transcript_path, agent_id, session_id] of [
    [t.mainTranscript, 'abc', 'S1'],
    [t.mainTranscript, 'agent-abc', 'S1'],
    [t.mainTranscript, 'abc', undefined],
    [own, 'abc', 'S1'],
    [own, 'agent-abc', 'S1'],
  ]) {
    const r = t.hook('commit', { agent_type: 'melon-stack:melon-builder', agent_id, session_id, transcript_path, tool_input: { command: 'git commit -m x' } });
    assert.equal(r.code, 2, `${transcript_path} ${agent_id}`);
    assert.match(r.err, /^context: 9k context now/);
  }
});

test('commit hook: no transcript to read, or one with no calls, is UNCHECKED, not silence', () => {
  const t = setup();
  const base = { agent_type: 'melon-stack:melon-builder', agent_id: 'abc', session_id: 'S1', transcript_path: t.mainTranscript, tool_input: { command: 'git commit -m x' } };
  const cases = [
    [{ agent_id: undefined }, /context UNCHECKED: no agent_id in the hook input/],
    [{ transcript_path: undefined }, /context UNCHECKED: no transcript_path in the hook input/],
    [{ agent_id: 'other' }, /context UNCHECKED: no transcript at .*agent-other\.jsonl/],
    [{ transcript_path: join(t.tmp, 'projects', '-x-work', 'S2.jsonl'), session_id: 'S2' }, /context UNCHECKED: no transcript at .*S2/],
  ];
  for (const [over, want] of cases) {
    const r = t.hook('commit', { ...base, ...over });
    assert.equal(r.code, 2);
    assert.match(r.err, want);
  }
  writeFileSync(join(t.sub, 'agent-abc.jsonl'), '{"type":"assistant","message":{"content":[]}}\n');
  const r = t.hook('commit', base);
  assert.equal(r.code, 2);
  assert.match(r.err, /context UNCHECKED: no calls with usage in .*agent-abc\.jsonl/);
});

test('session hook: off an issue branch, the orchestrator card then the short board on stdout', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[302] = issue(302, ['direction'], '## Order\n1. #1\n');
  });
  for (const source of ['resume', 'compact']) {
    const r = t.hook('session', { hook_event_name: 'SessionStart', source });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
    assert.ok(r.out.startsWith(`${CARD}\n\n## Pull requests (1)\n- #50 PR 50 [tier:h, ready, holds core-api] → #99\n`), r.out);
    assert.match(r.out, /## Building, no PR yet \(1\)\n- #3 Issue 3 /);
    assert.match(r.out, /## Next ready \(1 of 1, direction order\)\n- #1 Issue 1 /);
    assert.match(r.out, /Full board: melon status\n$/);
  }
  // A detached HEAD is not an issue branch.
  t.g('checkout', '-q', '--detach');
  assert.ok(t.hook('session', { source: 'resume' }).out.startsWith(CARD));
});

test('session hook: silent on an issue branch and inside a subagent', () => {
  const t = setup();
  t.g('checkout', '-qb', '70-hooks');
  assert.deepEqual(t.hook('session', { source: 'compact' }), { code: 0, out: '', err: '' });
  t.g('checkout', '-q', 'main');
  assert.deepEqual(t.hook('session', { source: 'compact', agent_id: 'abc' }), { code: 0, out: '', err: '' });
  assert.deepEqual(t.calls(), []);
});

test('session hook: a failing status prints the card and state UNCHECKED on stdout, exit 0', () => {
  const t = setup();
  t.setState((s) => {
    s.failOn = ['pr list'];
  });
  const r = t.hook('session', { source: 'resume' });
  assert.equal(r.code, 0);
  assert.ok(r.out.startsWith(`${CARD}\n\nstate UNCHECKED: `), r.out);
  assert.match(r.out, /\nstate UNCHECKED: gh pr list .*error connecting to api\.github\.com \(fake: pr list\); run melon status\n$/);
});

test('session hook: a big board stays under the 10,000-character cap', () => {
  const t = setup();
  t.setState((s) => {
    for (let n = 100; n < 160; n++) s.prs[n] = pr(n, { title: `A pull request with a long title to fill the line ${'x'.repeat(60)}`, body: `Closes #${n + 1000}` });
    for (let n = 200; n < 230; n++) s.issues[n] = issue(n, ['tier:m', 'status:building'], '**Owned paths:** `src/a.js`');
    for (let n = 400; n < 440; n++) s.issues[n] = issue(n, ['tier:s', 'status:ready'], '');
  });
  const r = t.hook('session', { source: 'resume' });
  assert.equal(r.code, 0);
  assert.ok(r.out.length < 10_000, `${r.out.length} characters`);
  assert.match(r.out, /## Pull requests \(61\)\n(- #.*\n){15}- … 46 more\n/);
  assert.match(r.out, /## Building, no PR yet \(31\)\n(- #.*\n){10}- … 21 more\n/);
  assert.match(r.out, /Full board: melon status\n$/);
});

test('commit hook: a context.limit that isn\'t a number is UNCHECKED, not silence', () => {
  const t = setup();
  writeFileSync(join(t.work, 'melon.config.json'), JSON.stringify({ context: { limit: '300k' } }));
  const r = t.hook('commit', { agent_type: 'melon-stack:melon-builder', agent_id: 'abc', session_id: 'S1', transcript_path: t.mainTranscript, tool_input: { command: 'git commit -m x' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /^context UNCHECKED: the limit "300k" isn't a number of tokens/);
});

test('launch hook: subagent_type matches whatever its case; a "<role> #<n>" description keeps its role whatever follows', () => {
  const t = setup();
  t.setState((s) => {
    s.issues[1].labels = ['tier:m'];
  });
  assert.deepEqual(t.hook('launch', agent('melon-stack:Melon-Builder', 'builder #1')), { code: 0, out: '', err: '' });
  assert.ok(t.calls().length > 0, 'the launch check ran');
  let r = t.hook('launch', agent('MELON-STACK:MELON-REVIEWER', 'builder #1'));
  assert.equal(r.code, 2);
  assert.match(r.err, /needs the description "reviewer #1"/);
  r = t.hook('launch', agent('melon-stack:melon-reviewer', 'reviewer #1: re-review the fix'));
  assert.deepEqual(r, { code: 0, out: '', err: '' });
});

test('a melon.config.json that isn\'t a JSON object is refused by every hook, never a pass', () => {
  for (const root of ['null', '[]', '3']) {
    const t = setup();
    writeFileSync(join(t.work, 'melon.config.json'), root);
    let r = t.hook('launch', agent('melon-stack:melon-builder', 'builder #1'));
    assert.equal(r.code, 2, root);
    assert.match(r.err, /melon\.config\.json must be a JSON object/);
    r = t.hook('commit', { agent_type: 'melon-stack:melon-builder', agent_id: 'abc', session_id: 'S1', transcript_path: t.mainTranscript, tool_input: { command: 'git commit -m x' } });
    assert.equal(r.code, 2, root);
    assert.match(r.err, /must be a JSON object/);
    r = t.hook('session', { source: 'resume' });
    assert.match(r.out, /\nstate UNCHECKED: .*must be a JSON object; run melon status\n$/);
  }
});
