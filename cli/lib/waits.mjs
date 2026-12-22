// Where a merged PR waited, from GitHub timestamps. Pure: events in, milliseconds out.
import { hasMarker, latestCheck, latestVerdict, planAgreedAfterPlan } from './rules.mjs';

export const WAITS = ['plan', 'review', 'merge', 'ci', 'owner'];

const ms = (iso) => Date.parse(iso ?? '');

/** Total length of possibly overlapping [from, to] spans, clipped to [lo, hi]. */
export function covered(spans, lo, hi) {
  let total = 0;
  let end = lo;
  for (const [from, to] of spans.map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)]).sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    total += to - Math.max(from, end);
    end = to;
  }
  return total;
}

/**
 * REST timeline events, reduced to { at, kind, body, label, merge } in time order.
 * `merge`: a commit with several parents (main merged in), which leaves an approval standing.
 */
export function events(timeline) {
  const kinds = { committed: 'commit', commented: 'comment', labeled: 'labeled', unlabeled: 'unlabeled' };
  return timeline
    .filter((e) => kinds[e.event])
    .map((e) => ({ kind: kinds[e.event], at: ms(e.created_at ?? e.committer?.date), body: e.body ?? '', label: e.label?.name, merge: (e.parents?.length ?? 0) > 1 }))
    .filter((e) => !Number.isNaN(e.at))
    .sort((a, b) => a.at - b.at);
}

/** Spans where `label` was on; one still on at `until` ends there. */
function labelSpans(evs, label, until) {
  const spans = [];
  let from = null;
  for (const e of evs) {
    if (e.label !== label) continue;
    if (e.kind === 'labeled') from ??= e.at;
    else if (from !== null) {
      spans.push([from, e.at]);
      from = null;
    }
  }
  if (from !== null) spans.push([from, until]);
  return spans;
}

/**
 * One merged PR's waits in ms, null where its events don't show one.
 * `pr`: the PR's events; `issues`: one event list per issue it closes; `runs`: CI runs on its
 * branch ([{ createdAt, updatedAt }]), or null when they couldn't be read.
 */
export function waitsFor({ tier, mergedAt, pr, issues = [], runs = null }) {
  const merged = ms(mergedAt);
  const out = { plan: null, review: null, merge: null, ci: null, owner: null, ciRuns: null };
  const comments = (evs) => evs.filter((e) => e.kind === 'comment' && e.at <= merged);

  if (tier === 'h') {
    const all = [...issues.flatMap(comments), ...comments(pr)].sort((a, b) => a.at - b.at);
    const plan = all.find((c) => hasMarker([c], 'TEST PLAN'));
    const asIso = (c) => ({ body: c.body, createdAt: new Date(c.at).toISOString() });
    const agreed = plan && all.find((c) => c.at >= plan.at && planAgreedAfterPlan([asIso(plan), asIso(c)]));
    if (agreed) out.plan = agreed.at - plan.at;
  }

  // Review: from the last commit before a verdict (or the previous verdict, if later) to that verdict.
  let approvedAt = null;
  let from = null;
  for (const e of pr) {
    if (e.at > merged) break;
    if (e.kind === 'commit') {
      from = e.at;
      if (!e.merge) approvedAt = null; // new code: the gate wants a new verdict
    }
    const v = e.kind === 'comment' ? latestVerdict([e]) : null;
    if (!v) continue;
    if (approvedAt === null && from !== null) out.review = (out.review ?? 0) + (e.at - from);
    approvedAt = v.verdict === 'APPROVE' ? (approvedAt ?? e.at) : null;
    from = e.at;
  }

  // Merge: from ready to merge (the approval, or S's recorded check) to merged.
  const check = comments(pr).findLast((c) => latestCheck([c])?.result === 'PASS');
  const readyAt = tier === 's' ? (check?.at ?? null) : approvedAt;
  if (readyAt !== null) {
    out.merge = merged - readyAt;
    if (runs) {
      const spans = runs.map((r) => [ms(r.createdAt), ms(r.updatedAt)]).filter(([a, b]) => b > readyAt && a < merged);
      out.ciRuns = spans.length;
      if (spans.length) out.ci = covered(spans, readyAt, merged);
    }
  }

  // Two needs-owner labels at once (PR and issue) are one wait.
  const owner = [pr, ...issues].flatMap((evs) => labelSpans(evs, 'needs-owner', merged)).filter(([a]) => a < merged);
  if (owner.length) out.owner = covered(owner, 0, merged);
  return out;
}

export function duration(t) {
  if (t === null) return '—';
  const min = t / 60_000;
  if (min < 1) return '<1m';
  if (min < 90) return `${Math.round(min)}m`;
  if (min < 48 * 60) return `${(min / 60).toFixed(1)}h`;
  return `${(min / 1440).toFixed(1)}d`;
}
