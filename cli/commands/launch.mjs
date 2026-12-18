// melon launch: the setup block for one builder or reviewer, and the refusal before an agent starts
// on a mis-tiered issue or into a held hotspot. Read-only: apart from one `git fetch` of the main
// branch (skipped by --check), it never writes to GitHub or git.
import { join } from 'node:path';
import { getIssue, getPrFiles, listOpenIssues } from '../lib/github.mjs';
import { closedIssues, hotspotsHeld, labelLine, TIERS, tierFromLabels } from '../lib/rules.mjs';
import { ghJson, tryRun } from '../lib/sh.mjs';
import { triageLine } from './finding.mjs';
import { transcriptRoot } from './ledger.mjs';
import { eligibleTier, lineItems, tierWarning } from './status.mjs';

export const help = `melon launch <issue> --role builder|reviewer [--check]
  Checks the issue, then prints the setup block to paste into the agent's prompt: branch, base sha
  (origin/<main> after one git fetch), worktree, scratch folder, tier, playbooks, agent description
  and subagent_type, owned paths, and what's in flight beside it. A reviewer block has no worktree.
  Refuses when:
    - the issue is closed, has no tier label or more than one, or its brief has no Owned paths line;
    - the issue is parked (an agent's finding, or side work): it's started only once triaged;
    - the tier label is below what the Owned paths need (the fix is the relabel command it prints);
    - a hotspot the issue needs (its Owned paths overlap it, or its "Hotspots it may touch" line
      names it) is held by another open PR (not parked, not closing this issue) or claimed by a
      status:building issue with no PR yet; or that line names a hotspot the config doesn't have;
    - --role reviewer on a tier:s issue (S has no reviewer).
  Warns (first line of the block; the launch goes ahead) when the label is above the eligible tier
  and the brief's **Tier:** line gives no reason the paths don't show. Eligible: the Owned-paths
  floor (tiers.nonLogic paths don't count toward a glob floor; an exact h/m path keeps its floor),
  M when a logic owned path overlaps a hotspot or the Hotspots line names one, M unless
  **Expected size:** is small. The reason is the text after "because" (after the tier:x token when
  there's none), less backticked spans, path-like words (a / or a file extension) and floor words
  (it, changes, touches, on, the, path, floor, hotspot, tier, owned, file, m, h, ...): fewer than
  3 words left is no reason.
  A gh call that fails prints UNCHECKED: never a pass.
  --check  the same checks, no fetch and no block: prints nothing when they pass (nor the warning)
  Exit 0: launch. 1: refused or unchecked (the message holds the fix). 2: usage.`;

const AGENTS = { builder: 'melon-stack:melon-builder', reviewer: 'melon-stack:melon-reviewer' };
const firstLine = (s) => String(s ?? '').trim().split('\n')[0];
const unchecked = (check, err) => `UNCHECKED ${check}: ${firstLine(err.message)}. Not a pass: re-run when it works.`;

/**
 * Hotspots an issue needs: those its Owned paths overlap (tierWarning's glob approximation, asked
 * with the hotspot's paths as the only floor), plus those its "Hotspots it may touch" line names.
 * `unknown`: names on that line the config doesn't have ("none" or a blank line names nothing).
 */
export function hotspotsNeeded(body, hotspots) {
  const line = labelLine(body, 'Hotspots it may touch') ?? '';
  const named = /^none\b/i.test(line) ? [] : lineItems(line);
  const known = new Set(hotspots.map((h) => h.name));
  const names = hotspots
    .filter((h) => named.includes(h.name) || tierWarning(body, ['tier:s'], { m: h.paths }) !== null)
    .map((h) => h.name);
  return { names, unknown: named.filter((n) => !known.has(n)) };
}

const FLOOR_WORDS = new Set(
  "it it's its this that changes change changed touches touch edits edit is are on in under to the a an and or of path paths floor floors hotspot hotspots tier owned file files s m h".split(' '),
);

/** The words of a brief's Tier reason the paths don't already show (see the help). */
export function tierReason(body) {
  const line = labelLine(body, 'Tier') ?? '';
  const at = line.search(/\bbecause\b/i);
  const text = at >= 0 ? line.slice(at + 'because'.length) : line.replace(/^\s*(tier:)?[smh]\b/i, '');
  return text
    .replace(/`[^`]*`/g, ' ')
    .split(/\s+/)
    .filter((w) => !w.includes('/') && !/\w\.\w+\W*$/.test(w))
    .map((w) => w.replace(/^[^\w']+|[^\w']+$/g, '').toLowerCase())
    .filter((w) => w && !FLOOR_WORDS.has(w));
}

/** The warning for a label above the eligible tier with no reason given; null otherwise. */
function overTierWarning(n, issue, config) {
  const label = tierFromLabels(issue.labels).tier;
  const eligible = eligibleTier(issue.body, config.tiers, config.hotspots);
  if (!label || !eligible || TIERS.indexOf(label) <= TIERS.indexOf(eligible.tier) || tierReason(issue.body).length >= 3) return null;
  const why = eligible.reasons.length ? eligible.reasons.join('; ') : 'no logic Owned path on a floor or hotspot, Expected size small';
  return `WARN #${n}: label says ${label}, eligible tier is ${eligible.tier} (${why}), and the brief's **Tier:** line gives no reason the paths don't show. Lower it: gh issue edit ${n} --remove-label tier:${label} --add-label tier:${eligible.tier}, or give the reason after "because".`;
}

function slug(title) {
  return (title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 3).join('-') || 'work';
}

/** Every check, in order. Returns { problems, inFlight } (inFlight only when it was read). */
function checks(n, role, config, issue) {
  const problems = [];
  if (issue.state && issue.state !== 'OPEN') problems.push(`#${n} is closed: launch only open work.`);
  if (issue.labels.includes('parked')) problems.push(triageLine(n));
  const { tier, count } = tierFromLabels(issue.labels);
  if (count === 0) problems.push(`#${n} has no tier label: gh issue edit ${n} --add-label tier:<s|m|h>`);
  if (count > 1) {
    const tiers = issue.labels.filter((l) => /^tier:[smh]$/.test(l));
    problems.push(`#${n} has ${count} tier labels (${tiers.join(', ')}): keep one, e.g. gh issue edit ${n} --remove-label ${tiers[0]}`);
  }
  if (!labelLine(issue.body, 'Owned paths')) {
    problems.push(`#${n}'s brief has no **Owned paths:** line, so the tier floor can't be checked: add one to the issue body (gh issue edit ${n} --body-file <file>).`);
  }
  const warn = tierWarning(issue.body, issue.labels, config.tiers);
  if (warn) {
    const need = /paths say ([smh])/.exec(warn)[1];
    problems.push(`#${n}: ${warn}. Raise the label: gh issue edit ${n} --remove-label tier:${tier} --add-label tier:${need}`);
  }
  if (role === 'reviewer' && tier === 's') problems.push(`#${n} is tier:s, and S has no reviewer: launch only the builder.`);

  const { names: needed, unknown } = hotspotsNeeded(issue.body, config.hotspots);
  if (unknown.length) {
    const names = config.hotspots.map((h) => h.name).join(', ') || 'none';
    problems.push(`#${n}'s "Hotspots it may touch" names ${unknown.join(', ')}, which the config doesn't have (configured: ${names}). Fix the line, or write "none".`);
  }

  // Holders, and the in-flight list for a builder's block.
  const wantInFlight = role === 'builder';
  if (!needed.length && !wantInFlight) return { problems, inFlight: null };
  let prs;
  let open;
  try {
    prs = ghJson(['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,labels,body']).map((p) => ({
      ...p,
      labels: p.labels.map((l) => l.name),
      closes: closedIssues(p.body),
    }));
    open = listOpenIssues(undefined, { body: true });
  } catch (err) {
    problems.push(unchecked('hotspots', err));
    return { problems, inFlight: null };
  }
  const bodyOf = new Map(open.map((i) => [i.number, i.body]));
  const ownedOf = (num) => labelLine(bodyOf.get(num), 'Owned paths');
  const inPr = new Set(prs.flatMap((p) => p.closes));
  const inFlight = [];
  for (const p of prs) {
    if (p.labels.includes('parked') || p.closes.includes(n)) continue;
    let held;
    try {
      held = hotspotsHeld(getPrFiles(p.number), config.hotspots);
    } catch (err) {
      problems.push(unchecked(`hotspots (PR #${p.number})`, err));
      continue;
    }
    for (const h of held.filter((h) => needed.includes(h))) {
      problems.push(`#${p.number} holds ${h}: merge #${p.number} first, or take the path out of #${n}'s Owned paths (and Hotspots line).`);
    }
    const owned = p.closes.map(ownedOf).filter(Boolean);
    const parts = [held.length ? `holds ${held.join('+')}` : 'holds no hotspot', owned.length && `owned paths ${owned.join('; ')}`];
    inFlight.push(`PR #${p.number} ${p.title}${p.closes.length ? ` → ${p.closes.map((c) => `#${c}`).join(' ')}` : ''}: ${parts.filter(Boolean).join('; ')}`);
  }
  for (const i of open) {
    if (i.number === n || !i.labels.includes('status:building') || inPr.has(i.number)) continue;
    const claims = hotspotsNeeded(i.body, config.hotspots).names.filter((h) => needed.includes(h));
    for (const h of claims) {
      problems.push(`#${i.number} (status:building, no PR yet) claims ${h}: let #${i.number} merge first, or take the path out of #${n}'s Owned paths (and Hotspots line).`);
    }
    inFlight.push(`#${i.number} ${i.title} (status:building, no PR yet): owned paths ${ownedOf(i.number) || 'not stated'}`);
  }
  return { problems, inFlight };
}

/** origin/<main> after one fetch; when the fetch fails, the last fetched sha, marked as such. */
function baseSha(config) {
  const main = config.mainBranch;
  const fetch = tryRun('git', ['fetch', '-q', 'origin', main], { cwd: config.root });
  const sha = tryRun('git', ['rev-parse', '--verify', '-q', `origin/${main}`], { cwd: config.root });
  const known = sha.status === 0 && sha.stdout ? sha.stdout : 'unknown';
  if (fetch.status === 0) return known;
  return `${known} (as of last fetch; fetch failed: ${firstLine(fetch.stderr || fetch.stdout || `exit ${fetch.status}`)})`;
}

export function main(args, config) {
  const n = /^\d+$/.test(args.positional[0] ?? '') ? Number(args.positional[0]) : 0;
  const role = args.flags.role;
  if (!n || !AGENTS[role] || args.positional.length > 1) {
    console.log(help);
    return 2;
  }
  let issue;
  try {
    issue = getIssue(n);
  } catch (err) {
    console.log(unchecked('issue', err));
    return 1;
  }
  const { problems, inFlight } = checks(n, role, config, issue);
  if (problems.length) {
    problems.forEach((p) => console.log(p));
    return 1;
  }
  if (args.flags.check) return 0;

  const tier = tierFromLabels(issue.labels).tier;
  const home = transcriptRoot(config); // the main checkout, even when run from a worktree
  const scratch = join(home, '.melon', 'scratch', `${n}-${role}`);
  const decided = '- Decided since the issue was written: <fill in, or "nothing">';
  const warning = overTierWarning(n, issue, config);
  const lines = [...(warning ? [warning, ''] : []), `Launch ${role} #${n} (tier:${tier})`, `Agent: description "${role} #${n}", subagent_type "${AGENTS[role]}"`, '', 'Prompt:'];
  if (role === 'builder') {
    const branch = `${n}-${slug(issue.title)}`;
    const worktree = join(home, '.melon', 'worktrees', branch);
    const base = baseSha(config);
    const sha = base.split(' ')[0];
    lines.push(
      `Build #${n} (tier:${tier}): ${issue.title}. Follow melon-mode → build + <task playbook: feature | bug-fix | refactor | systemic | maintenance-batch | perf; none for docs or copy>. The brief is the issue body: gh issue view ${n}.`,
      `- Worktree: ${worktree}, on branch \`${branch}\` from origin/${config.mainBranch} @ ${base}. Work only there.`,
      `  Create it: git worktree add -b ${branch} ${worktree} ${sha === 'unknown' ? `origin/${config.mainBranch}` : sha}`,
      `- Scratch: ${scratch}`,
      '- Ports and database: <fill in, or "none">',
      `- Owned paths: ${labelLine(issue.body, 'Owned paths')}`,
      '- In flight beside it:',
      ...(inFlight.length ? inFlight.map((l) => `  - ${l}`) : ['  - nothing']),
      decided,
    );
  } else {
    lines.push(
      `Review #${n} (tier:${tier}): ${issue.title}. Follow melon-mode → review. Phase 1: post the TEST PLAN on the issue now. Phase 2 starts when I send the PR number.`,
      '- Read-only: no worktree; read through `gh` and `git`.',
      `- Scratch: ${scratch}`,
      decided,
    );
  }
  if (!issue.labels.includes('status:building')) {
    const ready = issue.labels.includes('status:ready') ? ' --remove-label status:ready' : '';
    lines.push('', `Before launch: gh issue edit ${n} --add-label status:building${ready}`);
  }
  console.log(lines.join('\n'));
  return 0;
}
