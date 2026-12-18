// `--affected` selection: changed files → packages → each check's command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { affectedPlan, changedPackages, shellWord, workspaceGlobs } from '../lib/affected.mjs';

/** A repo tree from { path: content }; returns its root. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'melon-affected-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const twoPackages = () => tree({ 'package.json': '{}', 'a/package.json': '{}', 'b/package.json': '{}', 'a/src/x.js': '', 'b/y.js': '' });

test('files map to their nearest package once each, sorted; a deleted file still maps by its path', () => {
  const root = twoPackages();
  assert.deepEqual(changedPackages(root, ['a/src/x.js', 'a/src/gone.js', 'a/package.json']), { packages: ['a'], outside: [] });
  assert.deepEqual(changedPackages(root, ['b/y.js', 'a/src/x.js', 'b/deleted/dir/z.js']), { packages: ['a', 'b'], outside: [] });
});

test('a file at the root, or in no package, belongs to none: its check runs in full', () => {
  const root = twoPackages();
  assert.deepEqual(changedPackages(root, ['tsconfig.json', 'scripts/build.js', 'a/x.js']), { packages: ['a'], outside: ['tsconfig.json', 'scripts/build.js'] });
  const unit = { name: 'unit', run: 'npm test', affected: 'npm test -- {packages}' };
  const [p] = affectedPlan(root, [unit], ['a/x.js', 'tsconfig.json']).run;
  assert.equal(p.command, 'npm test');
  assert.equal(p.full, 'tsconfig.json');
});

test('declared workspaces limit what counts as a package (npm/yarn and pnpm forms)', () => {
  const files = { 'pkgs/a/package.json': '{}', 'pkgs/a/test/fixtures/app/package.json': '{}', 'pkgs/a/test/fixtures/app/i.js': '', 'tools/t/package.json': '{}' };
  const npm = tree({ ...files, 'package.json': JSON.stringify({ workspaces: ['pkgs/*', '!pkgs/skip'] }) });
  assert.deepEqual(workspaceGlobs(npm), ['pkgs/*', '!pkgs/skip']);
  assert.deepEqual(changedPackages(npm, ['pkgs/a/test/fixtures/app/i.js', 'tools/t/x.js']), { packages: ['pkgs/a'], outside: ['tools/t/x.js'] });
  const yarn = tree({ ...files, 'package.json': JSON.stringify({ workspaces: { packages: ['pkgs/*'] } }) });
  assert.deepEqual(workspaceGlobs(yarn), ['pkgs/*']);
  const pnpm = tree({ ...files, 'package.json': '{}', 'pnpm-workspace.yaml': "packages:\n  - 'pkgs/*'\n  # a comment\n  - \"tools/*\"\ncatalog:\n  x: 1\n" });
  assert.deepEqual(workspaceGlobs(pnpm), ['pkgs/*', 'tools/*']);
  assert.deepEqual(changedPackages(pnpm, ['pkgs/a/test/fixtures/app/i.js', 'tools/t/x.js']), { packages: ['pkgs/a', 'tools/t'], outside: [] });
  // None declared: the nearest package.json wins, fixture or not.
  const plain = tree({ ...files, 'package.json': '{}' });
  assert.equal(workspaceGlobs(plain), null);
  assert.deepEqual(changedPackages(plain, ['pkgs/a/test/fixtures/app/i.js']).packages, ['pkgs/a/test/fixtures/app']);
});

test('{packages} is shell-safe: a name with a space or ; neither splits nor injects', () => {
  const root = tree({ 'odd dir;echo INJECTED/package.json': '{}', "it's/package.json": '{}', 'ok/package.json': '{}' });
  const check = { name: 'unit', run: 'false', affected: 'printf "<%s>" {packages}' };
  const [p] = affectedPlan(root, [check], ['odd dir;echo INJECTED/f.js', "it's/f.js", 'ok/f.js']).run;
  const out = spawnSync(p.command, { shell: true, encoding: 'utf8' }).stdout;
  assert.equal(out, "<it's><odd dir;echo INJECTED><ok>");
  assert.equal(shellWord('pkgs/a-b_c@1.0'), 'pkgs/a-b_c@1.0');
});

test('plan: affected commands get only the packages under their paths; ciOnly is left to CI unless kept', () => {
  const root = twoPackages();
  const checks = [
    { name: 'web', run: 'w', affected: 'w {packages}', paths: ['a/**'] },
    { name: 'lint', run: 'l', paths: ['**/*.js'] },
    { name: 'e2e', run: 'e', ciOnly: true },
  ];
  const plan = affectedPlan(root, checks, ['a/src/x.js', 'b/y.js']);
  assert.deepEqual(plan.run.map((p) => [p.check.name, p.command]), [['web', 'w a'], ['lint', 'l']]);
  assert.deepEqual(plan.leftToCi, ['e2e']);
  assert.deepEqual(plan.packages, ['a', 'b']);
  assert.deepEqual(affectedPlan(root, checks, ['a/src/x.js'], { keep: ['e2e'] }).leftToCi, []);
});
