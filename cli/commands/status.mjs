// melon status: the live board, built from the tracker. Nobody maintains a status table by hand.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchesAny } from '../lib/glob.mjs';
import { getPrFiles, listOpenIssues, listOpenPrs } from '../lib/github.mjs';
import { directionOrder, readiness, record, recordLabels } from '../lib/records.mjs';
import { addsMigration, closedIssues, floorGlobs, hotspotsHeld, labelLine, nonLogicGlob, TIERS, tierFromLabels } from '../lib/rules.mjs';
import { ghJson } from '../lib/sh.mjs';

export const help = `melon status [--no-slots]
  In-flight PRs (tier, draft/ready, hotspots held, migration, stale), then work items:
  ready to start (every "Depends on: #n" closed), waiting on dependencies, building, blocked,
  needs-owner, and open issues with no tier. Each ready item shows what it unlocks,
  and an item waiting on a needs-owner one says so: owner input shouldn't hold other work.
  An item whose brief's "Owned paths:" fall under a higher tier than its label is flagged WARN.
  Ready items are listed in the order the direction record first mentions them; ready items it
  doesn't mention yet are listed apart, for the orchestrator to place.
  Record issues (decision log, owner list, direction, daily log) are left out. Parked issues
  (agent findings and side work, not started until triaged) are in no list: one line counts them.
  --no-slots  skip the per-PR file reads (faster; no hotspot/migration tags)
  --short     the board in brief (the session-start hook prints it): open PRs one line each,
              building items with no PR, the next 3 ready and the parked count; each list capped`;

const rank = (t) => TIERS.indexOf(t);
const days = (iso) => (Date.now() - Date.parse(iso)) / 86_400_000;
const tierOf = (labels) => tierFromLabels(labels).tier ?? '?';
const refs = (ns) => ns.map((n) => `#${n}`).join(' ');
const parkedLine = (n) =>
  `## Parked (${n}): triage with gh issue list --label parked; start one only if it's MVP-path work or a bug on a live user path, or the owner asked`;

/** A glob's literal part: everything before its first wildcard. */
const literal = (glob) => glob.split(/[*?{]/)[0];

/** The words on a brief line: backticked items when there are any, else the first word of each comma item. */
export function lineItems(line) {
  const quoted = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  return quoted.length ? quoted : line.split(',').map((p) => p.trim().split(/\s/)[0]).filter(Boolean);
}

/** The paths on a brief's `**Owned paths:**` line, or null when it has none. */
function ownedPaths(body) {
  const owned = labelLine(body, 'Owned paths');
  return owned ? lineItems(owned) : null;
}

/**
 * Owned paths are globs, so overlap is approximate: an owned path overlaps a glob when it (or its
 * literal part) matches the glob, or when the glob's literal part matches it. Returns why, or null.
 */
function overlap(path, glob) {
  if (matchesAny(path, [glob])) return path;
  if (matchesAny(literal(path), [glob])) return `${path} under ${glob}`;
  if (matchesAny(literal(glob), [path])) return `${path} overlaps ${glob}`;
  return null;
}

/** An owned path is logic unless it, or its literal part, matches a `tiers.nonLogic` glob. */
const ownedLogic = (path, tiers) => nonLogicGlob(path, tiers) === null && (!literal(path) || nonLogicGlob(literal(path), tiers) === null);

/**
 * The floor an issue's Owned paths need, by requiredTier's rule: a logic path on an `h`/`m` glob,
 * or any path on an exact `h`/`m` entry. `hEdits` is left out: a brief can't say whether a path is
 * appended to or edited. Returns { tier, why } (tier 's', why null when no floor applies), or null
 * when there is no Owned paths line.
 */
export function ownedFloor(body, tiers) {
  const paths = ownedPaths(body);
  if (!paths) return null;
  for (const tier of ['h', 'm']) {
    for (const path of paths) {
      for (const glob of floorGlobs(tiers[tier], ownedLogic(path, tiers))) {
        const why = overlap(path, glob);
        if (why) return { tier, why };
      }
    }
  }
  return { tier: 's', why: null };
}

/**
 * The tier an issue's `**Owned paths:**` line asks for, when it's above the tier label; null otherwise.
 * Non-logic owned paths (tests, docs, config) don't count toward a glob floor (see ownedFloor).
 */
export function tierWarning(body, labels, tiers) {
  const label = tierFromLabels(labels).tier;
  const floor = ownedFloor(body, tiers);
  if (!label || !floor || rank(floor.tier) <= rank(label)) return null;
  return `label says ${label}, paths say ${floor.tier} (${floor.why})`;
}

/**
 * The lowest tier a brief is eligible for, before any code: the Owned-paths floor; M when a logic
 * owned path overlaps a hotspot, or the "Hotspots it may touch" line names one; M unless
 * `**Expected size:**` is small (churn can't be ruled out). Returns { tier, reasons }, reasons
 * naming what raised it above S; null when there is no Owned paths line.
 */
export function eligibleTier(body, tiers, hotspots = []) {
  const floor = ownedFloor(body, tiers);
  if (!floor) return null;
  const reasons = floor.why ? [`paths say ${floor.tier} (${floor.why})`] : [];
  const paths = ownedPaths(body).filter((p) => ownedLogic(p, tiers));
  const hotLine = labelLine(body, 'Hotspots it may touch') ?? '';
  const named = /^none\b/i.test(hotLine) ? [] : lineItems(hotLine);
  for (const h of hotspots) {
    const why = paths.flatMap((p) => h.paths.map((g) => overlap(p, g))).find(Boolean);
    if (why) reasons.push(`hotspot ${h.name} (${why})`);
    else if (named.includes(h.name)) reasons.push(`names hotspot ${h.name}`);
  }
  const size = labelLine(body, 'Expected size') ?? '';
  if (!/^small\b/i.test(size)) reasons.push(size ? `Expected size: ${size.split(/[\s;,.]/)[0]}` : 'no Expected size');
  const tier = floor.tier === 'h' ? 'h' : reasons.length ? 'm' : 's';
  return { tier, reasons };
}

/** The direction record's body, or null when it can't be read (so no order is applied). */
function directionBody(config, openIssues) {
  let r;
  try {
    r = record(config, 'direction');
  } catch {
    return null;
  }
  if (r.kind === 'github-issue') {
    const found = openIssues.filter((i) => i.labels.includes(r.label));
    return found.length === 1 ? (found[0].body ?? '') : null;
  }
  if (r.kind === 'file') {
    const file = join(config.root, r.path);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  }
  return null;
}

export function main(args, config) {
  const prs = listOpenPrs();
  const skip = new Set([...recordLabels(config), ...config.status.untieredLabels]);
  const allIssues = listOpenIssues(undefined, { body: true });
  const tracked = allIssues.filter((i) => !i.labels.some((l) => skip.has(l)));
  // Parked issues still count as open dependencies, but are listed in no group until triaged.
  const parked = tracked.filter((i) => i.labels.includes('parked'));
  const issues = tracked.filter((i) => !i.labels.includes('parked'));
  const direction = directionBody(config, allIssues);
  const bodies = new Map(
    ghJson(['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,body']).map((p) => [p.number, p.body]),
  );
  const inPr = new Set();
  const prRows = [];
  const out = [];

  for (const p of prs) {
    const closes = closedIssues(bodies.get(p.number));
    closes.forEach((n) => inPr.add(n));
    const tags = [`tier:${tierOf(p.labels)}`, p.isDraft ? 'draft' : 'ready'];
    if (p.labels.includes('parked')) tags.push('parked');
    if (p.labels.includes('needs-owner')) tags.push('needs-owner');
    if (!p.labels.includes('parked') && days(p.updatedAt) > config.staleDays) tags.push(`stale ${Math.floor(days(p.updatedAt))}d`);
    if (!args.flags['no-slots'] && !p.labels.includes('parked')) {
      const files = getPrFiles(p.number);
      const held = hotspotsHeld(files, config.hotspots);
      if (held.length) tags.push(`holds ${held.join('+')}`);
      if (addsMigration(files, config.migrations)) tags.push('MIGRATION');
    }
    const row = `- #${p.number} ${p.title} [${tags.join(', ')}]${closes.length ? ` → ${refs(closes)}` : ''}`;
    prRows.push(row);
    out.push(row);
    const system = labelLine(bodies.get(p.number), 'System');
    if (system) out.push(`    system: ${system.length > 140 ? `${system.slice(0, 137)}...` : system}`);
  }

  const { ready, waiting, unlocks } = readiness(tracked);
  const ownerHeld = new Set(tracked.filter((i) => i.labels.includes('needs-owner')).map((i) => i.number));
  const onOwner = (on) => {
    const held = on.filter((n) => ownerHeld.has(n));
    return held.length ? ` · WARN ${refs(held)} needs the owner: ship a default there, or drop the dependency, so this can start` : '';
  };
  const line = (i, extra = '') => {
    const area = i.labels.find((l) => l.startsWith('area:'));
    const opens = unlocks.get(i.number);
    const warn = tierWarning(i.body, i.labels, config.tiers);
    return `- #${i.number} ${i.title} [tier:${tierOf(i.labels)}${area ? `, ${area}` : ''}]${extra}${opens?.length ? ` · unlocks ${refs(opens)}` : ''}${warn ? ` · WARN ${warn}` : ''}`;
  };
  const isReadyLabel = (i) => i.labels.includes('status:ready') && !inPr.has(i.number);
  const readyNow = ready.filter((i) => isReadyLabel(i) && !i.labels.includes('parked'));
  const order = direction === null ? null : directionOrder(direction);
  const readyGroups = order
    ? [
        ['Ready to start (dependencies closed), in direction order', readyNow.filter((i) => order.has(i.number)).sort((a, b) => order.get(a.number) - order.get(b.number)).map((i) => line(i))],
        ['Ready, not in direction yet (place each, or say why it waits)', readyNow.filter((i) => !order.has(i.number)).map((i) => line(i))],
      ]
    : [['Ready to start (dependencies closed; direction record not found, so unordered)', readyNow.map((i) => line(i))]];
  const building = issues.filter((i) => i.labels.includes('status:building') && !inPr.has(i.number)).map((i) => line(i));
  if (args.flags.short) {
    const capped = (rows, max) => [...rows.slice(0, max), ...(rows.length > max ? [`- … ${rows.length - max} more`] : [])];
    const ready = readyGroups.flatMap(([, rows]) => rows);
    const short = [
      `## Pull requests (${prRows.length})`,
      ...(prRows.length ? capped(prRows, 15) : ['none open']),
      ...(building.length ? ['', `## Building, no PR yet (${building.length})`, ...capped(building, 10)] : []),
      '',
      `## Next ready (${Math.min(3, ready.length)} of ${ready.length}${order ? ', direction order' : ', no direction record'})`,
      ...(ready.length ? ready.slice(0, 3) : ['none']),
      ...(parked.length ? ['', parkedLine(parked.length)] : []),
      '',
      'Full board: melon status',
    ];
    console.log(short.join('\n'));
    return 0;
  }
  console.log('## Pull requests');
  if (prs.length === 0) console.log('none open');
  out.forEach((l) => console.log(l));
  const groups = [
    ...readyGroups,
    ['Waiting on dependencies', waiting.filter(({ issue }) => !inPr.has(issue.number) && !issue.labels.includes('parked')).map(({ issue, on }) => line(issue, ` · waits on ${refs(on)}${onOwner(on)}`))],
    ['Building (no PR yet)', building],
    ['Blocked', issues.filter((i) => i.labels.includes('status:blocked')).map((i) => line(i))],
    ['Needs owner', issues.filter((i) => i.labels.includes('needs-owner')).map((i) => line(i))],
    ['No tier yet', issues.filter((i) => tierFromLabels(i.labels).count === 0).map((i) => line(i))],
  ];
  for (const [title, rows] of groups) {
    if (!rows.length) continue;
    console.log(`\n## ${title} (${rows.length})`);
    rows.slice(0, 25).forEach((r) => console.log(r));
    if (rows.length > 25) console.log(`- … ${rows.length - 25} more`);
  }
  if (parked.length) console.log(`\n${parkedLine(parked.length)}`);
  return 0;
}
