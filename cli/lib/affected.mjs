// `melon check --affected`: which packages a change touches, and the command each selected check
// runs for them. A check's `affected` command gets `{packages}`; a `ciOnly` check is left to CI.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { matchesAny } from './glob.mjs';

/**
 * The root's workspace globs: package.json `workspaces` (array or `{ packages }`), else
 * pnpm-workspace.yaml's `packages:` list. null when the root declares none.
 */
export function workspaceGlobs(root) {
  try {
    const ws = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces;
    const list = Array.isArray(ws) ? ws : ws?.packages;
    if (Array.isArray(list)) return list;
  } catch {}
  try {
    const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
    const block = yaml.match(/^packages:\s*\n((?:[ \t]+-.*\n?|[ \t]*#.*\n?|[ \t]*\n)*)/m)?.[1] ?? '';
    const list = [...block.matchAll(/^[ \t]+-[ \t]*['"]?([^'"#\n]+?)['"]?[ \t]*(?:#.*)?$/gm)].map((m) => m[1]);
    if (list.length) return list;
  } catch {}
  return null;
}

const inWorkspaces = (dir, globs) => {
  const clean = (g) => g.replace(/^\.\//, '').replace(/\/$/, '');
  const include = globs.filter((g) => !g.startsWith('!')).map(clean);
  const exclude = globs.filter((g) => g.startsWith('!')).map((g) => clean(g.slice(1)));
  return matchesAny(dir, include) && !matchesAny(dir, exclude);
};

/**
 * The package a changed file belongs to: the nearest directory above it with a package.json
 * (one of the root's workspaces, when it declares them), repo-relative. null for a file at the
 * root or outside every package: no package narrows it, so its checks run in full. A deleted
 * file still maps by its path.
 */
export function packageOf(root, file, workspaces = workspaceGlobs(root)) {
  for (let dir = dirname(file); dir !== '.' && dir !== '/'; dir = dirname(dir)) {
    if (existsSync(join(root, dir, 'package.json')) && (!workspaces || inWorkspaces(dir, workspaces))) return dir;
  }
  return null;
}

/** Packages (sorted, once each) the files belong to, and the files that belong to none. */
export function changedPackages(root, files, workspaces = workspaceGlobs(root)) {
  const packages = new Set();
  const outside = [];
  for (const f of files) {
    const p = packageOf(root, f, workspaces);
    if (p === null) outside.push(f);
    else packages.add(p);
  }
  return { packages: [...packages].sort(), outside };
}

/** One shell word: bare when safe, else single-quoted. */
export const shellWord = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * What `--affected` does with the selected checks. Each runnable check gets its command: the
 * `affected` command with `{packages}` = the changed packages under its `paths` (space-separated,
 * shell-quoted, repo-relative dirs), or `run` when it has no `affected` or a matched file is in
 * no package (`full` names that file). `ciOnly` checks are left to CI unless `keep` names them.
 */
export function affectedPlan(root, checks, changed, { keep = [] } = {}) {
  const workspaces = workspaceGlobs(root);
  const run = [];
  const leftToCi = [];
  for (const c of checks) {
    if (c.ciOnly === true && !keep.includes(c.name)) {
      leftToCi.push(c.name);
      continue;
    }
    if (!c.affected) {
      run.push({ check: c, command: c.run });
      continue;
    }
    const mine = c.paths ? changed.filter((p) => matchesAny(p, c.paths)) : changed;
    const { packages, outside } = changedPackages(root, mine, workspaces);
    if (outside.length || packages.length === 0) run.push({ check: c, command: c.run, full: outside[0] ?? 'no changed file in its paths' });
    else run.push({ check: c, command: c.affected.replaceAll('{packages}', packages.map(shellWord).join(' ')), packages });
  }
  return { run, leftToCi, packages: changedPackages(root, changed, workspaces).packages };
}
