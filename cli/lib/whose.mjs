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
const RELATIVE = /(?<![\w./:~-])[\w.@+-]+(?:\/[\w.@+-]+)+/g;
const ADDS = /\bgit\b[^\n;&|]*?\bworktree add\b([^\n;&|]*)/g;
const GOES_TO = /(?:\b(cd)|\s-C)\s+(?!\d+\b)(?:"([^"]+)"|'([^']+)'|((?:\\.|[^\s"'\\;&|()])+))/g; // not `grep -C 3`
const ON_GITHUB = /(?:(?:-R|--repo)[ =]["']?|github\.com[/:]|\brepos\/)([\w.-]+\/[\w.-]+)/g;
const expand = (p) => p.replace(/^~(?=\/|$)/, homedir());

/** The folders a command goes to (`cd`, `-C`), each from the last: [{ index, dir }], dir null when it can't be read. */
function goesTo(command, cwd) {
  let from = cwd ?? null;
  return [...command.matchAll(GOES_TO)].map((m) => {
    const to = expand(m[2] ?? m[3] ?? m[4].replace(/\\(.)/g, '$1'));
    const dir = /[$`]|^-/.test(to) || (from === null && !to.startsWith('/')) ? null : resolve(from ?? '/', to);
    if (m[1]) from = dir;
    return { index: m.index, dir };
  });
}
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
 * repo, or null when it can't tell. Where a call names several repos the first one counts, whichever
 * repo asks, so no call is in two repos' ledgers.
 */
export function repoFinder(root, encodeProjectDir) {
  const own = checkouts(root).sort((a, b) => b.path.length - a.path.length); // the innermost first; learn() adds other repos' worktrees too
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
  /** The first hit's repo; of ours, a checkout whose branch is known. The one the session is in has its recorded branch. */
  const first = (hits, { cwd, branch }) => {
    if (!hits.length || hits[0].other) return answer(hits[0]);
    const home = cwd && owner(cwd);
    const known = hits.filter((h) => !h.other).map((h) => (h === home ? branch : '') || h.branch);
    return { ours: true, branch: known.find(Boolean) ?? '' };
  };
  const ours = () => own.filter((c) => !c.other);
  const spaced = own.filter((c) => /[^\w.@+/-]/.test(c.path)); // PATH can't read these

  /** Remembers a worktree a command adds: by the time its cost is read, it may be gone. */
  const learn = (command, cwd) => {
    for (const m of command.matchAll(ADDS)) {
      const at = goesTo(command, cwd).filter((g) => g.index < m.index + m[0].length).at(-1);
      const from = at ? at.dir : resolve(cwd ?? '/');
      const words = m[1].trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ''));
      const b = words.findIndex((w) => /^-[bB]$/.test(w));
      const path = words.find((w, i) => w && !w.startsWith('-') && (b === -1 || i !== b + 1));
      const hit = from && owner(from);
      if (!path || path.includes('$') || !hit) continue;
      const added = resolve(from, expand(path));
      own.push(hit.other ? { path: added, other: true } : { path: added, branch: b === -1 ? '' : words[b + 1] });
      for (const known of cache.keys()) if (within(known, added)) cache.delete(known);
    }
  };

  /** The checkouts a text names, in its order: by path, or as owner/name on GitHub. */
  const mentioned = (text, cwd) => {
    const slugs = [...text.matchAll(ON_GITHUB)];
    const inSlug = (m) => slugs.some((g) => m.index >= g.index && m.index < g.index + g[0].length);
    const home = cwd && owner(cwd);
    return [
      ...[...text.matchAll(PATH)].map((m) => [m.index, owner(resolve(expand(m[0]).replace(/\.+$/, '')))]),
      // A relative path into the folder the session is in says nothing new (it may not be a path at all).
      ...(cwd ? [...text.matchAll(RELATIVE)].filter((m) => !inSlug(m)).map((m) => [m.index, owner(resolve(cwd, m[0]))]).filter(([, h]) => h !== home) : []),
      ...spaced.flatMap((c) => [c.path, c.path.replace(/ /g, '\\ ')].map((p) => [text.indexOf(p), c])).filter(([i]) => i !== -1),
      ...slugs.map((m) => [m.index, slug && name(m[1]) === name(slug) ? { branch: '' } : { other: true }]),
    ].filter(([, hit]) => hit).sort(([a], [b]) => a - b).map(([, hit]) => hit);
  };

  return {
    /** Where a call ({ files, command, prompt, cwd, branch }) worked: `at` the files it opened or the folders it went to; `names`, only mentioned. */
    call(c) {
      const command = c.command ?? '';
      learn(command, c.cwd);
      const at = [
        ...c.files.map(expand).filter((f) => c.cwd || f.startsWith('/')).map((f) => resolve(c.cwd ?? '/', f)),
        ...goesTo(command, c.cwd).map((g) => g.dir),
      ].map((p) => p && owner(p)).filter(Boolean);
      const names = [command, c.prompt ?? ''].flatMap((text) => mentioned(text, c.cwd));
      return { at: first(at.length ? [...at, ...names] : [], c), names: first(names, c) };
    },
    /** From the session's folder, which its recorded branch belongs to. */
    folder: (cwd, branch) => answer(owner(cwd), branch),
    /** From the transcript's own folder name, for entries that record no cwd. */
    projectDir: (dir, branch) => (ours().some((c) => dir === encodeProjectDir(c.path) || dir.startsWith(`${encodeProjectDir(c.path)}-`)) ? { ours: true, branch } : { ours: false }),
  };
}
