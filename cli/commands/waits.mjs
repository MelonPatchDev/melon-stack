// melon waits: the time half of the ledger. The ledger says what a PR cost; this says where it sat.
import { getTimeline, sayIgnored } from '../lib/comments.mjs';
import { getPr } from '../lib/github.mjs';
import { closedIssues, localDate, tierFromLabels } from '../lib/rules.mjs';
import { ghJson } from '../lib/sh.mjs';
import { duration, events, WAITS, waitsFor } from '../lib/waits.mjs';

export const help = `melon waits [<pr>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
  Where merged PRs waited, from GitHub timestamps: one PR, or every PR merged since the date
  (default: 14 days ago), as the median and the longest per tier.
    plan    H: the first TEST PLAN to PLAN AGREED
    review  the last commit before a verdict to that verdict, added up over the rounds
    merge   ready to merge (the approval that still stood; for S the last recorded passing check) to merged
    ci      the part of merge with CI running on the PR's branch; "runs" counts those runs, so
            more than one usually means main moved under an approved PR, or CI went red
    owner   time under needs-owner, on the PR or an issue it closes
  A wait the timestamps don't show is "—", never zero. Commit times stand in for the hand-back,
  so review reads long when the builder kept checking after its last commit. Checkpoint rulings
  leave no timestamp and aren't measured.`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function runsOn(branch, createdAt, config) {
  if (!branch) return null;
  try {
    const runs = ghJson(['run', 'list', '--workflow', config.ci.workflow, '--branch', branch, '--json', 'createdAt,updatedAt', '--limit', '50']) ?? [];
    return runs.filter((r) => r.createdAt >= createdAt); // an older PR may have used the same branch name
  } catch {
    return null;
  }
}

function measure(p, config) {
  const tier = tierFromLabels(p.labels).tier ?? '?';
  const read = (n) => {
    const { timeline, ignored } = getTimeline(n, config);
    sayIgnored(ignored);
    return events(timeline);
  };
  const issues = closedIssues(p.body).map(read);
  return { pr: p.number, tier, ...waitsFor({ tier, mergedAt: p.mergedAt, pr: read(p.number), issues, runs: runsOn(p.headRefName, p.createdAt, config) }) };
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** "median (longest #pr)" for one wait over a tier's PRs. */
function cell(rows, wait) {
  const seen = rows.filter((r) => r[wait] !== null);
  if (!seen.length) return '—';
  const top = seen.reduce((a, b) => (b[wait] > a[wait] ? b : a));
  return `${duration(median(seen.map((r) => r[wait])))} (${duration(top[wait])} #${top.pr})`;
}

export function main(args, config) {
  const number = args.positional[0];
  if (number) {
    const { state } = getPr(number);
    if (state !== 'MERGED') {
      console.log(`#${number} isn't merged; melon waits reads merged PRs.`);
      return 1;
    }
    const p = ghJson(['pr', 'view', String(number), '--json', 'number,labels,body,headRefName,createdAt,mergedAt']);
    const row = measure({ ...p, labels: p.labels.map((l) => l.name) }, config);
    if (args.flags.json) console.log(JSON.stringify(row, null, 2));
    else console.log(`#${number} (tier:${row.tier}): ${WAITS.map((w) => `${w} ${duration(row[w])}`).join(' · ')} · runs ${row.ciRuns ?? '—'}`);
    return 0;
  }

  const since = args.flags.since ?? localDate(new Date(Date.now() - 14 * 86_400_000), config.timeZone);
  const until = args.flags.until ?? '9999-99-99';
  if (!DATE.test(since) || !DATE.test(until)) {
    console.log('--since and --until take YYYY-MM-DD');
    return 2;
  }
  const merged = ghJson(['pr', 'list', '--state', 'merged', '--limit', '500', '--json', 'number,labels,body,headRefName,createdAt,mergedAt']).filter((p) => {
    const d = (p.mergedAt ?? '').slice(0, 10);
    return d >= since && d <= until;
  });
  const rows = [];
  const unread = [];
  for (const p of merged) {
    try {
      rows.push(measure({ ...p, labels: p.labels.map((l) => l.name) }, config));
    } catch {
      unread.push(p.number);
    }
  }
  if (args.flags.json) {
    console.log(JSON.stringify({ since, until: args.flags.until ?? null, prs: rows, unread }, null, 2));
    return unread.length ? 1 : 0;
  }
  console.log(`Waits for PRs merged since ${since}${args.flags.until ? ` to ${until}` : ''}: median (longest)`);
  console.log(`| Tier | Merged | ${WAITS.join(' | ')} | runs |`);
  console.log(`|---|---|${WAITS.map(() => '---|').join('')}---|`);
  for (const tier of ['s', 'm', 'h', '?']) {
    const of = rows.filter((r) => r.tier === tier);
    if (!of.length) continue;
    const counted = of.filter((r) => r.ciRuns !== null);
    const runs = counted.length ? (counted.reduce((n, r) => n + r.ciRuns, 0) / counted.length).toFixed(1) : '—';
    console.log(`| ${tier} | ${of.length} | ${WAITS.map((w) => cell(of, w)).join(' | ')} | ${runs} |`);
  }
  if (!rows.length) console.log(`| — | 0 | ${WAITS.map(() => '—').join(' | ')} | — |`);
  if (unread.length) console.log(`UNCHECKED: ${unread.map((n) => `#${n}`).join(', ')} couldn't be read.`);
  return unread.length ? 1 : 0;
}
