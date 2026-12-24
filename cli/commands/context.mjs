// melon context: how full an agent's context is now, from its own session transcript. Agents
// can't see their context size; this lets a builder decide to hand back at a milestone.
import { readFileSync } from 'node:fs';
import { collectAll, fmt, summarize } from '../lib/ledger.mjs';
import { transcriptRoot } from './ledger.mjs';

export const help = `melon context <issue> [--role builder|reviewer|…] [--limit <tokens>] [--projects <dir>] [--quiet]
melon context --transcript <file> [--limit <tokens>] [--quiet]
  The context size at the latest call of the most recent agent working on the issue (a subagent
  named "builder #<issue>", or a session on a branch "<issue>-…"), from its transcript; or, with
  --transcript, of that one transcript file (the commit hook passes the builder's own).
  Exit 1 when it's over --limit (default: config context.limit): stop at this milestone, write the
  hand-off (pickup-and-pause playbook, Pause), and a fresh agent continues from the PR's Plan and State.
  --transcript also exits 1 when the file can't be read or holds no calls (UNCHECKED: never a pass).
  --quiet  print nothing when under the limit
  Run it where the agents run; transcripts live in ~/.claude/projects.`;

const report = (who, t, limit, quiet) => {
  const over = t.ctx > limit;
  if (over || !quiet) {
    console.log(`${who}: ${fmt(t.ctx)} context now (peak ${fmt(t.peak)}, ${t.calls} calls)${over ? ` — over ${fmt(limit)}: hand back at this milestone (pickup-and-pause playbook, Pause)` : ''}`);
  }
  return over ? 1 : 0;
};

export function main(args, config) {
  const raw = args.flags.limit ?? config.context.limit;
  const limit = Number(raw);
  if (raw === true || raw === '' || raw === null || !Number.isFinite(limit) || limit <= 0) {
    console.log(`context UNCHECKED: the limit ${JSON.stringify(raw)} isn't a number of tokens: fix context.limit in melon.config.json, or pass --limit <tokens>.`);
    return 2;
  }
  const quiet = Boolean(args.flags.quiet);
  if (args.flags.transcript !== undefined) {
    const file = args.flags.transcript;
    if (typeof file !== 'string' || args.positional.length) {
      console.log(help);
      return 2;
    }
    let t;
    try {
      t = summarize(readFileSync(file, 'utf8'));
    } catch (err) {
      console.log(`context UNCHECKED: can't read ${file} (${err.code ?? err.message}). Not a pass.`);
      return 1;
    }
    if (!t.calls) {
      console.log(`context UNCHECKED: no calls with usage in ${file}. Not a pass.`);
      return 1;
    }
    return report('context', t, limit, quiet);
  }
  const issue = Number(args.positional[0]);
  if (!issue) {
    console.log(help);
    return 2;
  }
  const role = typeof args.flags.role === 'string' ? args.flags.role : null;
  const wanted = (t) => t.issues.includes(issue) && (!role || t.role === role);
  const { transcripts, unplaced } = collectAll(transcriptRoot(config), args.flags.projects);
  const mine = transcripts
    .filter(wanted)
    .sort((a, b) => String(a.last ?? '').localeCompare(String(b.last ?? '')));
  const t = mine.at(-1);
  if (!t) {
    console.log(`No transcript found for #${issue}${role ? ` (${role})` : ''}${unplaced.some(wanted) ? ', but one whose repo is unclear: pass --transcript' : ''}.`);
    return 0;
  }
  return report(`${t.role} #${issue}`, t, limit, quiet);
}
