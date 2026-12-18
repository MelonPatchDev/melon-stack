// melon focus: which files of a PR deserve a deep review, and their diff alone. The rest of the
// PR gets a skim, so an H review costs depth only where a break would be systemic.
import { getPr, getPrFiles } from '../lib/github.mjs';
import { codeChurn, focusFiles, requiredTier } from '../lib/rules.mjs';
import { git, tryRun } from '../lib/sh.mjs';
import { vendoredCopies } from '../lib/vendored.mjs';

export const help = `melon focus <pr> [--diff]
  Lists the PR's focus files (systemic paths, edits to rule docs, held hotspots) with their
  changed lines, and the rest as a one-line summary. Files in a vendored CLI copy that match its
  melon-manifest.json at the head are left out of both, as the gate leaves them out of churn.
  --diff  print the diff of the focus files only (against the merge base with main)`;

export function main(args, config) {
  const number = args.positional[0];
  if (!number) {
    console.log(help);
    return 2;
  }
  const pr = getPr(number);
  const all = getPrFiles(number);
  const main = config.mainBranch;
  const fetched = tryRun('git', ['fetch', '-q', 'origin', main, `+refs/pull/${number}/head:refs/melon/pr-${number}`], { cwd: config.root });
  const { copies, matched, tiers } = fetched.status === 0 ? vendoredCopies(all, pr.headRefOid, config.root, config.tiers) : { copies: [], matched: [], tiers: config.tiers };
  const files = all.filter((f) => !matched.includes(f));
  const focus = focusFiles(files, tiers, config.hotspots);
  const { tier } = requiredTier(all, tiers, { hotspots: config.hotspots });
  const rest = files.filter((f) => !focus.some((x) => x.path === f.path));

  console.log(`#${number}: ${all.length} files; the change alone needs tier:${tier}.`);
  for (const c of copies) {
    const left = c.match.filter((f) => matched.includes(f)).length;
    if (left) console.log(`Vendored copy ${c.dir}/ matches its manifest: ${left} files not listed (reviewed upstream).`);
  }
  if (focus.length === 0) {
    console.log('No focus files: review the whole diff at normal depth.');
  } else {
    console.log(`Focus (${focus.length}; read in depth):`);
    for (const f of focus) console.log(`- ${f.path} (${f.churn} lines; ${f.why})`);
  }
  console.log(`Skim (${rest.length} files, ${codeChurn(rest, tiers.churnIgnore)} code lines): ${rest.slice(0, 8).map((f) => f.path).join(', ')}${rest.length > 8 ? ', …' : ''}`);

  if (args.flags.diff && focus.length) {
    if (fetched.status !== 0) throw new Error(fetched.stderr);
    console.log('');
    console.log(git(['diff', `origin/${main}...${pr.headRefOid}`, '--', ...focus.map((f) => f.path)], { cwd: config.root }));
  }
  return 0;
}
