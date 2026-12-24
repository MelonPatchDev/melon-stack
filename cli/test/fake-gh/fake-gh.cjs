// A fake `gh` for integration tests: answers from a JSON state file (FAKE_GH_STATE), applies
// writes to it, and logs every call (FAKE_GH_LOG). Only the calls the melon CLI makes exist.
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');

const statePath = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify(argv)}\n`);

const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const flags = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
const pick = (obj, fields) => Object.fromEntries(fields.split(',').map((f) => [f, obj[f]]));
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const fail = (msg) => {
  process.stderr.write(msg);
  process.exit(1);
};
const labelObjs = (names) => names.map((name) => ({ name }));
const prJson = (p) => ({ ...p, labels: labelObjs(p.labels) });
const issueJson = (i) => ({ ...i, labels: labelObjs(i.labels) });
const now = () => new Date(Date.now() + (state.tick = (state.tick ?? 0) + 1) * 1000).toISOString();

// failOn: calls (argv joined, by prefix) that fail like a network error, for UNCHECKED paths.
const failing = (state.failOn ?? []).find((prefix) => argv.join(' ').startsWith(prefix));
if (failing) fail(`error connecting to api.github.com (fake: ${failing})\nsecond line`);

// onCall: { <prefix>: <shell command> }, run before answering: something that happens meanwhile.
for (const [prefix, command] of Object.entries(state.onCall ?? {})) {
  if (argv.join(' ').startsWith(prefix)) require('node:child_process').execSync(command);
}

const [group, cmd, num] = argv;
const pr = () => state.prs[num] ?? fail(`no PR ${num}`);
const issue = () => state.issues[num] ?? fail(`no issue ${num}`);

// A comment's author: `user` as a login or { login, type }; without one, an account with write access.
const user = (c) => (typeof c.user === 'string' ? { login: c.user, type: 'User' } : c.user === undefined ? { login: 'owner', type: 'User' } : c.user);
const rest = (c) => ({ ...c, created_at: c.created_at ?? c.createdAt, user: user(c) });

if (group === 'api') {
  const path = argv.find((a) => a.startsWith('repos/')) ?? '';
  const [, kind, id, what] = /\{repo\}\/(\w+)\/([^/]+)\/(\w+)/.exec(path) ?? [];
  if (kind === 'collaborators' && state.permissions?.[id] === null) fail(`gh: ${id} is not a user (HTTP 404)`);
  else if (kind === 'collaborators') out({ permission: state.permissions?.[decodeURIComponent(id)] ?? (id === 'owner' ? 'admin' : 'read') });
  else if (what === 'timeline') out([(state.timelines?.[id] ?? []).map((e) => (e.event === 'commented' ? rest(e) : e))]);
  else if (what === 'comments') out([((state.prs[id] ?? state.issues[id])?.comments ?? []).map(rest)]);
  else out([state.files[id] ?? []]);
} else if (group === 'pr' && cmd === 'view') {
  out(pick(prJson(pr()), flag('json')));
} else if (group === 'pr' && cmd === 'list') {
  const want = (flag('state') ?? 'open').toUpperCase();
  out(Object.values(state.prs).filter((p) => p.state === want).map((p) => pick(prJson(p), flag('json'))));
} else if (group === 'pr' && cmd === 'comment') {
  pr().comments.push({ body: flag('body'), createdAt: now() });
  save();
} else if (group === 'pr' && cmd === 'edit') {
  const p = pr();
  p.labels = [...p.labels.filter((l) => !flags('remove-label').includes(l)), ...flags('add-label')];
  save();
} else if (group === 'pr' && cmd === 'ready') {
  pr().isDraft = argv.includes('--undo');
  save();
} else if (group === 'pr' && cmd === 'merge') {
  const p = pr();
  if (flag('match-head-commit') !== p.headRefOid) fail('head moved');
  p.state = 'MERGED';
  p.mergedAt = now();
  p.mergedSubject = flag('subject');
  save();
} else if (group === 'issue' && cmd === 'view') {
  out(pick(issueJson(issue()), flag('json')));
} else if (group === 'issue' && cmd === 'list') {
  const label = flag('label');
  out(
    Object.values(state.issues)
      .filter((i) => (flag('state') === 'all' || i.state === 'OPEN') && (!label || i.labels.includes(label)))
      .map((i) => pick(issueJson(i), flag('json'))),
  );
} else if (group === 'issue' && cmd === 'create') {
  const n = String((state.nextIssue = (state.nextIssue ?? 500) + 1));
  state.issues[n] = { number: Number(n), title: flag('title'), body: flag('body'), labels: flag('label').split(','), state: 'OPEN', comments: [], updatedAt: now() };
  save();
  out(`https://github.com/o/r/issues/${n}\n`);
} else if (group === 'issue' && cmd === 'comment') {
  issue().comments.push({ body: flag('body'), createdAt: now() });
  save();
} else if (group === 'issue' && cmd === 'edit') {
  const i = issue();
  i.labels = [...i.labels.filter((l) => !flags('remove-label').includes(l)), ...flags('add-label')];
  // raceOnEdit[n]: another writer's whole-body edit lands right after this one, once.
  const race = state.raceOnEdit?.[num];
  if (race !== undefined) delete state.raceOnEdit[num];
  if (flag('body') !== undefined) issue().body = race ?? flag('body');
  save();
} else if (group === 'issue' && cmd === 'close') {
  issue().state = 'CLOSED';
  save();
} else if (group === 'run' && cmd === 'list') {
  // runs: { <sha>: [{ status, event }] }; branchRuns: { <branch>: [{ createdAt, updatedAt }] }
  out((flag('branch') ? (state.branchRuns?.[flag('branch')] ?? []) : (state.runs?.[flag('commit')] ?? [])).map((r) => pick(r, flag('json'))));
} else if (group === 'workflow' && cmd === 'run') {
  // logged only
} else if (group === 'label' && cmd === 'list') {
  out(state.labels.map((name) => ({ name })));
} else if (group === 'label' && cmd === 'create') {
  state.labels.push(num);
  save();
} else {
  fail(`fake gh: unsupported ${argv.join(' ')}`);
}
