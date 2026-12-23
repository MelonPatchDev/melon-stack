// `melon check --affected` end to end: a two-package repo with an origin, one package changed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'melon.mjs');

const CHECKS = [
  { name: 'unit', run: 'echo unit-all', affected: 'echo unit-for {packages}', paths: ['a/**', 'b/**'] },
  { name: 'typecheck', run: 'echo tsc', paths: ['**/*.ts'] },
  { name: 'lint', run: 'echo lint', paths: ['**/*.ts'] },
  { name: 'docs', run: 'echo docs', paths: ['docs/**'] },
  { name: 'e2e', run: 'echo e2e-ran', ciOnly: true },
];

function setup(checks = CHECKS) {
  const tmp = mkdtempSync(join(tmpdir(), 'melon-affected-it-'));
  // A gh that only leaves a mark: nothing here may reach GitHub.
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${join(tmp, 'gh-called')}"\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const env = {
    ...process.env,
    MELON_LOCK_DIR: tmp, // keeps the machine-wide check lock away from real checks
    PATH: `${bin}:${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const work = join(tmp, 'work');
  mkdirSync(work);
  const g = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8' }).trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), content);
  };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(tmp, 'origin.git')], { env });
  g('init', '-q', '-b', 'main');
  write('melon.config.json', JSON.stringify({ checks }));
  write('.gitignore', '.melon/\n');
  write('package.json', '{}');
  write('a/package.json', '{}');
  write('a/src/x.ts', 'x\n');
  write('b/package.json', '{}');
  write('b/src/y.ts', 'y\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', join(tmp, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', '1-change');
  write('a/src/x.ts', 'x2\n');
  g('commit', '-qam', 'change a');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [CLI, 'check', ...args], { cwd: work, env, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { run, work, write, g, ghCalled: () => existsSync(join(tmp, 'gh-called')) };
}

const lastLine = (out) => out.trimEnd().split('\n').pop();

test('--affected --list: only the changed package for the affected command, plus path-matched typecheck and lint', () => {
  const t = setup();
  const r = t.run('--affected', '--list');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^1 changed path\(s\); affected: a; left to CI: e2e\. Would run:$/m);
  assert.match(r.out, /^ {2}unit: echo unit-for a$/m);
  assert.match(r.out, /^ {2}typecheck: echo tsc$/m);
  assert.match(r.out, /^ {2}lint: echo lint$/m);
  assert.doesNotMatch(r.out, /\bb\b|docs|e2e-ran/);
});

test('--affected runs the narrowed command; ciOnly is "left to CI", and the result line says so', () => {
  const t = setup();
  const r = t.run('--affected');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^– e2e left to CI$/m);
  assert.equal(lastLine(r.out), 'melon check: PASS (3 run; affected: a; left to CI: e2e)');
  assert.equal(readFileSync(join(t.work, '.melon', 'logs', 'unit.log'), 'utf8').trim(), 'unit-for a');
  assert.ok(!existsSync(join(t.work, '.melon', 'logs', 'e2e.log')), 'e2e never ran');
});

test('without --affected, affected and ciOnly change nothing: run runs, ciOnly runs locally', () => {
  const t = setup();
  const r = t.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(lastLine(r.out), 'melon check: PASS (4 run)');
  assert.equal(readFileSync(join(t.work, '.melon', 'logs', 'unit.log'), 'utf8').trim(), 'unit-all');
  assert.equal(readFileSync(join(t.work, '.melon', 'logs', 'e2e.log'), 'utf8').trim(), 'e2e-ran');
});

test('a changed root file runs the affected check in full, and says why', () => {
  const t = setup();
  t.write('a/src/x.ts', 'x3\n');
  t.write('b/src/root-ish.ts', '');
  let r = t.run('--affected', '--list');
  assert.match(r.out, /^ {2}unit: echo unit-for a b$/m);
  t.write('tsconfig.ts', '');
  r = t.run('--affected', '--list');
  // tsconfig.ts isn't under unit's paths, so unit stays narrowed; a root file under them doesn't.
  assert.match(r.out, /^ {2}unit: echo unit-for a b$/m);
  const wide = setup([{ name: 'unit', run: 'echo unit-all', affected: 'echo unit-for {packages}' }]);
  wide.write('tsconfig.ts', '');
  r = wide.run('--affected');
  assert.match(r.out, /^ {2}unit: full run \(tsconfig\.ts\)$/m);
  assert.equal(readFileSync(join(wide.work, '.melon', 'logs', 'unit.log'), 'utf8').trim(), 'unit-all');
});

test('a failing affected run: FAIL with the mode, exit 1', () => {
  const t = setup([{ name: 'unit', run: 'true', affected: 'echo boom {packages}; exit 1' }]);
  const r = t.run('--affected');
  assert.equal(r.code, 1, r.out);
  assert.equal(lastLine(r.out), 'melon check: FAIL (unit; affected: a)');
});

test('--affected --record refuses with the reason and posts nothing', () => {
  const t = setup();
  const r = t.run('--affected', '--record', '1');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--affected is not recorded: S evidence is `melon check --record`/);
  assert.ok(!t.ghCalled(), 'nothing posted');
});

test('--affected with --full is an error; --only picks the checks (a named ciOnly runs); --skip is listed', () => {
  const t = setup();
  let r = t.run('--affected', '--full');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--affected and --full contradict/);
  r = t.run('--affected', '--only', 'unit,e2e');
  assert.equal(r.code, 0, r.out);
  assert.equal(lastLine(r.out), 'melon check: PASS (2 run; skipped: typecheck, lint; affected: a)');
  assert.equal(readFileSync(join(t.work, '.melon', 'logs', 'e2e.log'), 'utf8').trim(), 'e2e-ran');
  r = t.run('--affected', '--skip', 'lint');
  assert.equal(lastLine(r.out), 'melon check: PASS (2 run; skipped: lint; affected: a; left to CI: e2e)');
});

test('no affected or ciOnly anywhere: --affected selects and runs exactly what path selection does', () => {
  const plain = CHECKS.map(({ affected, ciOnly, ...c }) => c);
  const t = setup(plain);
  const list = t.run('--affected', '--list').out;
  const names = [...list.matchAll(/^ {2}(\w+): (.*)$/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(names, [['unit', 'echo unit-all'], ['typecheck', 'echo tsc'], ['lint', 'echo lint'], ['e2e', 'echo e2e-ran']]);
  assert.match(t.run('--list').out, /Would run: unit, typecheck, lint, e2e$/m);
  const r = t.run('--affected');
  assert.equal(lastLine(r.out), 'melon check: PASS (4 run; affected: a)');
});
