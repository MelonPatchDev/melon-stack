// melon gate: every mechanical merge condition, checked by script so no agent reasons about it.
import { getRecords, ignoredText, undecided, undecidedText } from '../lib/comments.mjs';
import { matchesAny } from '../lib/glob.mjs';
import { getIssue, getPr, getPrFiles, listOpenPrs } from '../lib/github.mjs';
import {
  addsMigration,
  closedIssues,
  hasMarker,
  hotspotsHeld,
  isBelow,
  latestCheck,
  latestVerdict,
  maxTier,
  missingSections,
  planAgreedAfterPlan,
  blankLabels,
  codeChurn,
  requiredTier,
  tierFromLabels,
  todoViolations,
} from '../lib/rules.mjs';
import { graduations, graduationTarget } from '../lib/records.mjs';
import { gh, tryRun } from '../lib/sh.mjs';
import { vendoredCopies } from '../lib/vendored.mjs';
import { triageLine } from './finding.mjs';
import { readDecisionLog } from './records.mjs';

export const help = `melon gate <pr> [--fix] [--json]
  Checks a PR against the mechanical merge conditions:
    tier label (raised automatically: H for a logic file on a systemic path or an edit to a rule
    doc; M for a logic file on an M path, a hotspot held by a logic file, or code churn over
    tiers.sMaxChurn. tiers.nonLogic files (tests, docs, config) don't raise a glob floor or a
    hotspot, but an exact h/m path keeps its floor for any file; files in a vendored CLI copy that
    match its melon-manifest.json at the head don't count as churn), needs-owner/parked (and owner-review when
    gate.ownerReviewBlocks is on), Closes #n and no closed issue still parked (not triaged), required
    PR sections (pr.requiredSectionsByTier for the tier, else pr.requiredSections), the change
    questions for the tier, TODOs without an issue number, decisions graduated (every open decision-log entry for a closed issue has a
    "D<n> → <where>" line, and the file it names exists at the head, with the line or the test
    named after "›"), hotspot clashes and the migration slot against other open PRs, a clean
    merge with main, and evidence for its tier:
      S: a "MELON CHECK: PASS @ <sha>" comment covering the head (melon check --record); checks
         it lists as "not run" make melon merge run CI. A docs-only S change needs no change
         questions.
      M/H: a TEST PLAN and "REVIEW VERDICT: APPROVE @ <sha>" covering the head; H also needs
           PLAN AGREED posted after the TEST PLAN (an M builder doesn't wait for the plan)
  Comments count only from accounts with write access, or apps in recordApps; others are named.
  One whose author's access can't be read, and that could change the result, fails the gate.
  A recorded sha covers the head when the PR's only commits since are merges (merging main in).
  A stale approval lists the paths changed since it; without an approval, the gate says how long
  ago the reviewer last posted, and whether to resume it (within an hour) or launch a fresh one.
  --fix   raise the tier label to what the paths require
  --json  print the results as JSON`;

/**
 * True when `sha` is the head, or the PR added no commits of its own since `sha` other than
 * merges: commits that arrived from main by merging it in don't count.
 */
function covers(sha, head, cwd, main) {
  if (!sha) return false;
  if (head.startsWith(sha) || sha.startsWith(head)) return true;
  const r = tryRun('git', ['rev-list', '--no-merges', `${sha}..${head}`, `^origin/${main}`], { cwd });
  return r.status === 0 && r.stdout === '';
}

/** Files the PR's own commits (not merges of main) changed between `sha` and `head`. */
function changedSince(sha, head, cwd, main) {
  const r = tryRun('git', ['log', '--no-merges', '--name-only', '--format=', `${sha}..${head}`, `^origin/${main}`], { cwd });
  return r.status === 0 ? [...new Set(r.stdout.split('\n').filter(Boolean))] : [];
}

// A resumed agent re-reads its context from the prompt cache, which lasts about an hour.
const REVIEWER_CACHE_MINUTES = 60;

/** How long ago the reviewer last posted, and whether to resume it or launch a fresh one. */
function reviewerAge(comments) {
  const times = comments
    .filter((c) => /^(TEST PLAN|REVIEW VERDICT)\b|\[reviewer #\d+\]\s*$/.test(c.body ?? ''))
    .map((c) => Date.parse(c.createdAt ?? ''))
    .filter((t) => !Number.isNaN(t));
  if (!times.length) return '';
  const minutes = Math.round((Date.now() - Math.max(...times)) / 60000);
  const age = minutes < 120 ? `${minutes}m` : `${Math.round(minutes / 60)}h`;
  return minutes < REVIEWER_CACHE_MINUTES
    ? `; reviewer last posted ${age} ago: resume it`
    : `; reviewer last posted ${age} ago: launch a fresh one with the TEST PLAN link`;
}

/** The file's text at `head`, or null when it isn't there. */
function fileAt(head, path, cwd) {
  const r = tryRun('git', ['cat-file', '-p', `${head}:${path}`], { cwd });
  return r.status === 0 ? r.stdout : null;
}

/**
 * Decisions graduate: each open decision-log entry for an issue this PR closes must be named in a
 * "D<n> → <where>" line, and a file (and line) it names must exist at the head. Merge then
 * removes those entries from the log.
 */
function checkGraduations({ pr, issues, head, cwd, config, add, warn }) {
  const grads = graduations(pr.body);
  const log = readDecisionLog(config);
  if (log.error) {
    if (grads.size) warn('decisions graduate', `decision log not read: ${log.error}`);
    return;
  }
  const owed = log.entries.filter((e) => e.for.some((n) => issues.includes(n))).map((e) => e.id);
  const missing = owed.filter((id) => !grads.has(id));
  const bad = [];
  for (const [id, text] of grads) {
    if (!text) {
      bad.push(`${id} names nowhere`);
      continue;
    }
    const t = graduationTarget(text);
    if (!t) continue; // a ground rule, or "nothing: the code makes it obvious"; the reviewer checks it
    const body = fileAt(head, t.path, cwd);
    const n = body === null ? -1 : body.split('\n').length;
    if (n < 0) bad.push(`${id} → ${t.path} isn't in the PR`);
    else if (t.name && !body.includes(t.name)) bad.push(`${id} → ${t.path} has no test named "${t.name}"`);
    else if (t.line && t.line > n) bad.push(`${id} → ${t.path}:${t.line} is past the end (${n} lines)`);
  }
  const problems = [
    ...(missing.length ? [`${missing.join(', ')} open in the decision log (${log.where}) for this work: add "D<n> → <where it now lives>" under Decisions`] : []),
    ...bad,
  ];
  if (!owed.length && !grads.size) return;
  add(problems.length === 0, 'decisions graduate', problems.length ? problems.join('; ') : [...grads.keys()].join(', '));
}

export function evaluate(number, config, { fix = false } = {}) {
  const results = [];
  const add = (ok, name, detail = '') => results.push({ ok, name, detail });
  const warn = (name, detail) => results.push({ ok: true, warn: true, name, detail });

  const pr = getPr(number);
  const files = getPrFiles(number);

  const isOpen = pr.state === 'OPEN';
  const needsOwner = pr.labels.includes('needs-owner');
  const parked = pr.labels.includes('parked');
  add(isOpen, 'open', isOpen ? '' : pr.state);
  add(!needsOwner, 'no needs-owner label', needsOwner ? 'waits for an owner-only action' : '');
  add(!parked, 'not parked', parked ? 'remove `parked` first' : '');
  // An issue it closes that's still parked was never triaged (an agent's finding, or side work).
  const issues = closedIssues(pr.body);
  const untriaged = issues.flatMap((i) => {
    try {
      return getIssue(i, 'labels').labels.includes('parked') ? [triageLine(i)] : [];
    } catch (err) {
      return [`UNCHECKED #${i}: ${String(err.message).trim().split('\n')[0]}`];
    }
  });
  add(untriaged.length === 0, 'closes no parked issue', untriaged.join('; '));
  if (config.gate?.ownerReviewBlocks) {
    const review = pr.labels.includes('owner-review');
    add(!review, 'no owner-review label', review ? 'gate.ownerReviewBlocks: the owner removes the label after deciding' : '');
  }

  // The PR head, fetched once: the vendored-copy manifest and the merge checks read it.
  const cwd = config.root;
  const main = config.mainBranch;
  const fetched = tryRun('git', ['fetch', '-q', 'origin', main, `+refs/pull/${number}/head:refs/melon/pr-${number}`], { cwd });
  const head = pr.headRefOid;

  // Tier: one label, never below what the change requires (paths, edits, churn, hotspots).
  // Files in a vendored copy that still match its manifest were reviewed upstream: their lines
  // don't count as churn, but its paths still count for the h/m lists.
  const { copies, matched, tiers } = fetched.status === 0 ? vendoredCopies(files, head, cwd, config.tiers) : { copies: [], matched: [], tiers: config.tiers };
  const held = hotspotsHeld(files, config.hotspots);
  const { tier: need, reasons } = requiredTier(files, tiers, { hotspots: config.hotspots });
  const { tier: labelled, count } = tierFromLabels(pr.labels);
  const tier = labelled ? maxTier(labelled, need) : need;
  const why = need === 's' ? '' : ` (${reasons.slice(0, 3).join('; ')}${reasons.length > 3 ? '; …' : ''})`;
  if (count > 1) {
    add(false, 'one tier label', `found ${count}`);
  } else if (!labelled || isBelow(labelled, need)) {
    if (fix) {
      const argv = ['pr', 'edit', String(number), '--add-label', `tier:${need}`];
      if (labelled) argv.push('--remove-label', `tier:${labelled}`);
      gh(argv);
      add(true, 'tier label', `set tier:${need}${why}`);
    } else {
      add(false, 'tier label', `${labelled ? `tier:${labelled} is below` : 'missing; needs'} tier:${need}${why}. --fix sets it`);
    }
  } else {
    add(true, 'tier label', `tier:${tier}${need !== tier ? ` (the change alone needs tier:${need})` : ''}`);
  }
  for (const c of copies) {
    const notCounted = codeChurn(c.match.filter((f) => matched.includes(f)), config.tiers.churnIgnore);
    const differ = c.differ.map((f) => f.path.slice(c.dir.length + 1));
    if (differ.length) warn('vendored copy', `${c.dir}/: ${notCounted} lines match its manifest and are not counted; differ from it and count: ${differ.slice(0, 5).join(', ')}${differ.length > 5 ? ', …' : ''}`);
    else add(true, 'vendored copy', `${c.dir}/ matches its manifest: ${notCounted} lines not counted`);
  }

  // PR body.
  add(issues.length > 0, 'closes an issue', issues.length ? issues.map((i) => `#${i}`).join(', ') : 'add "Closes #<n>"');
  const missing = missingSections(pr.body, config.pr.requiredSectionsByTier?.[tier] ?? config.pr.requiredSections);
  add(missing.length === 0, 'PR sections', missing.length ? `missing: ${missing.join(', ')}` : '');
  // A docs-only S change has no system effect to describe; the daily log falls back to the title.
  const docsOnly = tier === 's' && files.length > 0 && files.every((f) => matchesAny(f.path, config.docsOnly));
  const blank = docsOnly ? [] : blankLabels(pr.body, config.pr.changeQuestions?.[tier] ?? []);
  add(blank.length === 0, 'change questions answered', docsOnly ? 'docs only: none needed' : blank.length ? `blank or missing for tier:${tier}: ${blank.join(', ')}` : '');

  // TODOs in added lines.
  const todos = files.filter((f) => !matchesAny(f.path, config.todo.ignore)).flatMap((f) => todoViolations(f, config.todo.pattern));
  add(
    todos.length === 0,
    'TODOs have an issue number',
    todos.slice(0, 5).map((t) => `${t.path}:${t.line}`).join(', '),
  );

  // Hotspots and the migration slot against other open PRs.
  const migrates = addsMigration(files, config.migrations);
  const others = listOpenPrs().filter((p) => p.number !== pr.number && !p.labels.includes('parked'));
  if (held.length || migrates) {
    const clashes = [];
    const otherMigrations = [];
    for (const o of others) {
      const oFiles = getPrFiles(o.number);
      const shared = hotspotsHeld(oFiles, config.hotspots).filter((h) => held.includes(h));
      if (shared.length) clashes.push(`#${o.number} (${shared.join(', ')})`);
      if (migrates && addsMigration(oFiles, config.migrations)) otherMigrations.push(`#${o.number}`);
    }
    add(clashes.length === 0, 'no hotspot clash', clashes.length ? clashes.join('; ') : `holds ${held.join(', ') || 'none'}`);
    if (migrates) add(otherMigrations.length === 0, 'migration slot free', otherMigrations.join(', '));
  } else {
    add(true, 'no hotspot clash', 'holds none');
  }

  // Merge with main.
  if (fetched.status !== 0) {
    add(false, 'fetch', fetched.stderr);
  } else {
    const mt = tryRun('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', `origin/${main}`, head], { cwd });
    const conflictFiles = mt.stdout.split('\n').slice(1).filter(Boolean);
    add(mt.status === 0, 'merges cleanly with main', mt.status === 0 ? '' : conflictFiles.slice(0, 5).join(', ') || mt.stderr);
    const upToDate = tryRun('git', ['merge-base', '--is-ancestor', `origin/${main}`, head], { cwd }).status === 0;
    if (!upToDate) warn('contains latest main', 'main has moved; merge it in before CI (M/H) or merge');

    // Textual conflicts with other open PRs: not a failure (two additive changes to one index
    // file conflict harmlessly), but the orchestrator sequences them and resolves at merge.
    if (others.length) {
      const refspecs = others.map((o) => `+refs/pull/${o.number}/head:refs/melon/pr-${o.number}`);
      tryRun('git', ['fetch', '-q', 'origin', ...refspecs], { cwd });
      const conflicts = [];
      for (const o of others) {
        const ref = `refs/melon/pr-${o.number}`;
        if (tryRun('git', ['rev-parse', '-q', '--verify', ref], { cwd }).status !== 0) continue;
        const r = tryRun('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', head, ref], { cwd });
        if (r.status === 1) conflicts.push(`#${o.number} (${r.stdout.split('\n').slice(1).filter(Boolean).slice(0, 3).join(', ')})`);
      }
      if (conflicts.length) warn('no conflict with other open PRs', `conflicts with ${conflicts.join('; ')}: merge in dependency order and resolve at the second merge`);
    }

    checkGraduations({ pr, issues, head, cwd, config, add, warn });
  }

  // Evidence for the tier.
  let ciNeeded = false;
  const { records, unread, ignored } = getRecords(number, config);
  const onIssues = tier === 's' ? [] : issues.map((i) => getRecords(i, config));
  ignored.push(...onIssues.flatMap((r) => r.ignored));
  if (ignored.length) warn('records not counted', ignoredText(ignored));
  let unsure;
  if (tier === 's') {
    const passes = (rec) => rec?.result === 'PASS' && covers(rec.sha, head, cwd, main);
    // A check that couldn't run locally, or was skipped, proved nothing: CI runs it instead (melon merge).
    const missing = (rec) => [...(rec?.mode ?? '').matchAll(/(?:not run|skipped):\s*([^;)]+)/g)].map((m) => m[1].trim()).join(', ');
    const rec = latestCheck(records);
    const recorded = passes(rec);
    add(recorded, 'checks recorded for the head', rec ? `${rec.result} @ ${rec.sha.slice(0, 9)} (${rec.mode})` : 'run `melon check --record <pr>`');
    const notRun = missing(rec);
    if (recorded && notRun) {
      ciNeeded = true;
      warn('every check ran locally', `not run: ${notRun}; melon merge runs CI for this PR`);
    }
    const answer = (list) => {
      const r = latestCheck(list);
      return passes(r) ? `pass ${missing(r)}` : 'fail';
    };
    unsure = undecided(answer, records, unread);
    const skippedTests = recorded && /skipped tests: ([^;)]+)/.exec(rec.mode)?.[1];
    if (skippedTests) warn('no test skipped itself', skippedTests);
  } else {
    const all = [...onIssues.flatMap((r) => r.records), ...records];
    const planned = hasMarker(all, 'TEST PLAN');
    const agreed = planAgreedAfterPlan(all);
    add(planned, 'test plan posted', planned ? '' : 'reviewer posts TEST PLAN on the issue or PR');
    if (tier === 'h') add(agreed, 'test plan agreed', agreed ? '' : planned ? 'PLAN AGREED (builder, or the orchestrator when it settles) after the TEST PLAN' : 'needs a TEST PLAN first');
    const approves = (verdict) => verdict?.verdict === 'APPROVE' && covers(verdict.sha, head, cwd, main);
    const v = latestVerdict(records);
    const approved = approves(v);
    let detail = v ? `${v.verdict} @ ${v.sha.slice(0, 9)}` : 'no verdict yet';
    if (v?.verdict === 'APPROVE' && !approved) {
      const changed = changedSince(v.sha, head, cwd, main);
      detail += ` (new commits since${changed.length ? `, touching ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ', …' : ''}: re-review those` : ''})`;
    }
    if (!approved) detail += reviewerAge(all);
    add(approved, 'reviewer approves the head', detail);
    const plan = (list) => `${hasMarker(list, 'TEST PLAN')} ${tier === 'h' && planAgreedAfterPlan(list)}`;
    unsure = [
      ...undecided((list) => approves(latestVerdict(list)), records, unread),
      ...undecided(plan, all, [...onIssues.flatMap((r) => r.unread), ...unread]),
    ];
  }
  if (unsure.length) add(false, "every deciding record's author read", undecidedText(unsure));

  const ok = results.every((r) => r.ok);
  return { ok, tier, pr, records, unread, files, results, ciNeeded };
}

export function main(args, config) {
  const number = args.positional[0];
  if (!number) {
    console.log(help);
    return 2;
  }
  const r = evaluate(number, config, { fix: args.flags.fix === true });
  if (args.flags.json) {
    console.log(JSON.stringify({ ok: r.ok, tier: r.tier, results: r.results }, null, 2));
  } else {
    console.log(`Gate for #${number} (tier:${r.tier}): ${r.ok ? 'PASS' : 'FAIL'}`);
    for (const x of r.results) {
      const mark = !x.ok ? '✗' : x.warn ? '!' : '✓';
      console.log(`${mark} ${x.name}${x.detail ? ` — ${x.detail}` : ''}`);
    }
  }
  return r.ok ? 0 : 1;
}
