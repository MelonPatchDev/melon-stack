// Vendored CLI copies (melon init) in a PR: files that still match the copy's manifest were
// reviewed upstream, so gate and focus leave their lines out of churn.
import { tryRun } from './sh.mjs';

/**
 * The manifest beside VERSION in a vendored copy: { version, files: { <path in the copy>: <git
 * blob id> } }. melon gate finds a copy by this file and doesn't count churn in files whose blob
 * at the PR head is the one listed. A copy without it (older than this) counts in full.
 */
export const MANIFEST_FILE = 'melon-manifest.json';

/**
 * The vendored copies the PR touches, found by their manifest at `head` (a commit in `cwd`), and
 * the tiers config with the matching files added to churnIgnore. For each copy: `match`, the
 * changed files whose blob at the head is the one the manifest lists (and the manifest itself),
 * and `differ`, every other changed file in the copy. `matched` is every copy's `match` except
 * paths with glob characters, which can't be listed as globs and so count. A copy without a
 * manifest isn't found, so its files count as before.
 */
export function vendoredCopies(files, head, cwd, tiers) {
  const copies = findCopies(files, head, cwd);
  const matched = copies.flatMap((c) => c.match).filter((f) => !/[*?{]/.test(f.path));
  const ignoring = matched.length ? { ...tiers, churnIgnore: [...(tiers.churnIgnore ?? []), ...matched.map((f) => f.path)] } : tiers;
  return { copies, matched, tiers: ignoring };
}

function findCopies(files, head, cwd) {
  const dirs = new Set(files.flatMap((f) => f.path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
  if (!dirs.size) return [];
  const listed = tryRun('git', ['ls-tree', '-z', '--name-only', head, '--', ...[...dirs].map((d) => `${d}/${MANIFEST_FILE}`)], { cwd });
  if (listed.status !== 0) return [];
  const copies = [];
  for (const manifestPath of listed.stdout.split('\0').filter(Boolean)) {
    const dir = manifestPath.slice(0, -MANIFEST_FILE.length - 1);
    let manifest;
    try {
      const text = tryRun('git', ['cat-file', '-p', `${head}:${manifestPath}`], { cwd });
      manifest = JSON.parse(text.status === 0 ? text.stdout : null);
    } catch {
      continue;
    }
    if (typeof manifest?.files !== 'object' || manifest.files === null) continue;
    const tree = tryRun('git', ['ls-tree', '-r', '-z', head, '--', `${dir}/`], { cwd });
    const blobs = new Map(
      tree.stdout.split('\0').filter(Boolean).map((entry) => {
        const [meta, path] = entry.split('\t');
        return [path, meta.split(' ')[2]];
      }),
    );
    const match = [];
    const differ = [];
    for (const f of files.filter((x) => x.path.startsWith(`${dir}/`))) {
      const listedBlob = manifest.files[f.path.slice(dir.length + 1)];
      if (f.path === manifestPath || (listedBlob && listedBlob === blobs.get(f.path))) match.push(f);
      else differ.push(f);
    }
    copies.push({ dir, match, differ });
  }
  return copies;
}
