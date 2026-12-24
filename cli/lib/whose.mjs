// Which repo a call in a transcript worked on, from the paths and repo names in its tool inputs.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { tryRun } from './sh.mjs';

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const within = (path, root) => path === root || path.startsWith(`${root}/`);
const PATH = /(?<![\w.:/-])~?\/[\w.@+-]+(?:\/[\w.@+-]+)*/g;
const ADDS = /\bgit\b[^\n;&|]*?\bworktree add\b([^\n;&|]*)/g;
const GOES_TO = /(?:\bcd|\s-C)\s+["']?([^\s"';&|]+)/g;
const ON_GITHUB = /(?:(?:-R|--repo)[ =]["']?|github\.com[/:]|\brepos\/)([\w.-]+\/[\w.-]+)/g;
const name = (slug) => slug.toLowerCase().replace(/\.git$|\.$/, '');

/** The repo's checkouts as git lists them, a removed but unpruned worktree included. */
function checkouts(root) {
  const r = tryRun('git', ['worktree', 'list', '--porcelain'], { cwd: existsSync(root) ? root : undefined });
  const list = existsSync(root) && r.status === 0 ? r.stdout.split('\n\n') : [];
  const found = list.map((block, i) => ({
    path: /^worktree (.+)$/m.exec(block)?.[1],
    // A linked worktree stays on its branch; the main checkout moves between them, so today's says nothing.
    branch: i === 0 ? '' : (/^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? ''),
  }));
  return found.length ? found : [{ path: root, branch: '' }];
}

/**
 * Lookups for the repo at `root`. Each answers { ours: true, branch }, { ours: false } for another
 * repo, or null when it can't tell.
 */
export function repoFinder(root, encodeProjectDir) {
  const own = checkouts(root).sort((a, b) => b.path.length - a.path.length); // the innermost first
  const remote = existsSync(root) ? tryRun('git', ['remote', 'get-url', 'origin'], { cwd: root }).stdout : '';
  const slug = /[:/]([^/:]+\/[^/:]+?)\/?$/.exec(remote)?.[1];
  const home = homedir();
  const settings = join(home, '.claude'); // plugins are clones too, and reading one isn't work on it

  /** The checkout a path is in; a path that's gone counts by its name. */
  const cache = new Map();
  const owner = (path) => {
    if (cache.has(path)) return cache.get(path);
    let hit = null;
    if (path === home || path === '/' || path === settings) hit = null; // a home folder kept in git isn't a project
    else if (existsSync(join(path, '.git'))) hit = own.find((c) => c.path === path || c.path === real(path)) ?? { other: true };
    else hit = own.find((c) => c.path === path) ?? owner(dirname(path));
    cache.set(path, hit);
    return hit;
  };
  const answer = (hit, branch) => (!hit ? null : hit.other ? { ours: false } : { ours: true, branch: branch ?? hit.branch });
  const spaced = own.filter((c) => /[^\w.@+/-]/.test(c.path)); // PATH can't read these

  /** Remembers a worktree a command adds to this repo: by the time its cost is read, it may be gone. */
  const learn = (text, cwd) => {
    for (const m of text.matchAll(ADDS)) {
      const at = [...text.slice(0, m.index).matchAll(GOES_TO), ...m[0].matchAll(GOES_TO)].at(-1)?.[1];
      const from = resolve(cwd ?? '/', (at ?? '.').replace(/^~/, home));
      const words = m[1].trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ''));
      const b = words.findIndex((w) => /^-[bB]$/.test(w));
      const path = words.find((w, i) => w && !w.startsWith('-') && (b === -1 || i !== b + 1));
      const hit = owner(from);
      if (!path || path.includes('$') || !hit || hit.other) continue;
      const added = resolve(from, path.replace(/^~/, home));
      own.push({ path: added, branch: b === -1 ? '' : words[b + 1] });
      for (const known of cache.keys()) if (within(known, added)) cache.delete(known);
    }
  };

  return {
    /** From a call's tool inputs. Ours wins when a call names several repos. */
    named(texts, cwd) {
      let other = null;
      for (const text of texts) {
        learn(text, cwd);
        const hits = [
          ...[...text.matchAll(PATH)].map(([p]) => owner(resolve(p.replace(/^~/, home).replace(/\.+$/, '')))),
          ...spaced.filter((c) => text.includes(c.path) || text.includes(c.path.replace(/ /g, '\\ '))),
          ...[...text.matchAll(ON_GITHUB)].map(([, s]) => (slug && name(s) === name(slug) ? { branch: '' } : { other: true })),
        ].filter(Boolean);
        const mine = hits.filter((h) => !h.other);
        if (mine.length) return answer(mine.find((h) => h.branch) ?? mine[0]);
        if (hits.length) other = { ours: false };
      }
      return other;
    },
    /** From the session's folder, which its recorded branch belongs to. */
    folder: (cwd, branch) => answer(owner(cwd), branch),
    /** From the transcript's own folder name, for entries that record no cwd. */
    projectDir: (dir, branch) => (own.some((c) => dir === encodeProjectDir(c.path) || dir.startsWith(`${encodeProjectDir(c.path)}-`)) ? { ours: true, branch } : { ours: false }),
  };
}
