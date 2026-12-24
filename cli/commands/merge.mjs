// melon merge: gate → CI per tier → squash merge → daily-log line → S-batch CI on main.
// The person or agent running it makes no quality judgment; the gate and CI do.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { getRecords, sayIgnored, undecided, undecidedText } from '../lib/comments.mjs';
import { ciState, comment, getIssue, getPr, listOpenPrs } from '../lib/github.mjs';
import { causedBy, closedIssues, impactSummary, latestCheck, ledgerLine as bodyLedger, localDate, tierFromLabels } from '../lib/rules.mjs';
import { gh, ghJson, git, tryRun } from '../lib/sh.mjs';
import { decisionEntries, graduations, record, removeEntries } from '../lib/records.mjs';
import { evaluate } from './gate.mjs';
import { readDecisionLog, updateRecord } from './records.mjs';
import { ledgerFor, ledgerLine } from './ledger.mjs';

/** The measured ledger from transcripts; never blocks a merge. */
function measuredLedger(number, config) {
  try {
    return ledgerLine(ledgerFor(number, config));
  } catch (err) {
    return `ledger unavailable: ${err.message.split('\n')[0]}`;
  }
}

/** " · fixes an escape from #12 (tier:m)" for each closed issue with a "Caused by: #n" line. */
function escapeTags(body) {
  const tags = [];
  for (const n of closedIssues(body)) {
    let causes = [];
    try {
      causes = causedBy(getIssue(n, 'body').body);
    } catch {
      continue;
    }
    for (const p of causes) {
      let tier = '?';
      try {
        tier = tierFromLabels(getPr(p).labels).tier ?? '?';
      } catch {
        // not a PR in this repo; keep the number
      }
      tags.push(` · fixes an escape from #${p} (tier:${tier})`);
    }
  }
  return tags.join('');
}

/** After the merge, the PR's graduated decisions leave the decision log. Never fails the merge. */
function graduate(pr, config) {
  const ids = [...graduations(pr.body).keys()];
  if (!ids.length) return;
  const dl = readDecisionLog(config);
  if (dl.error) return console.log(`Decision log not updated (${dl.error}); remove ${ids.join(', ')} by hand.`);
  const present = ids.filter((id) => dl.entries.some((e) => e.id === id));
  if (!present.length) return console.log(`Decision log ${dl.where}: nothing to remove for ${ids.join(', ')}.`);
  if (!dl.issue) return console.log(`Decision log ${dl.where}: remove ${present.join(', ')} (graduated in #${pr.number}).`);
  // Removed from a fresh read and checked after, so a decision another role added meanwhile survives.
  const gone = (body) => !decisionEntries(body).some((e) => present.includes(e.id));
  try {
    const r = updateRecord(config, 'decisionLog', (body) => ({ body: removeEntries(body, present), check: gone }));
    if (r.error) throw new Error(r.error);
    console.log(`Decision log ${dl.where}: ${present.join(', ')} graduated and removed.`);
  } catch (err) {
    console.log(`Decision log ${dl.where} not updated (${err.message.split('\n')[0]}); remove ${present.join(', ')} by hand.`);
  }
}

export const help = `melon merge <pr> [--ledger "<text>"] [--dry-run]
  1. Runs melon gate; stops on any failure.
  2. M/H: needs a head that contains the tip of its base branch, and green CI on it. A draft is
     marked ready (which starts CI) and melon merge exits 3 ("run again when CI finishes"). A red
     run sends the PR back to draft and exits 1.
     A ready PR with no run on its head (main was merged in) is marked draft and ready again,
     which starts CI; exit 3. While a run of ci.workflow on the head hasn't finished (one the
     PR doesn't list yet, or a dispatched one), it waits instead: exit 3.
     M/H where ci.requiredFor leaves the tier out: a complete "melon check --full --record <pr>"
     pass on this exact head, or a passing run of ci.workflow on it. After merging the base
     branch in, record again.
     S: no PR CI; the recorded melon check stands in.
  3. Squash-merges (title + " (#n)"), pinned to the gated head, and deletes the remote branch
     (a failure there is a warning; the local branch stays for the orchestrator's worktree cleanup).
  4. Adds "- #n <Impact first sentence> (<ledger>)" to today's daily log (records.dailyLog), creating it
     (and closing older ones) when needed. A closed issue with "Caused by: #p" adds
     " · fixes an escape from #p (tier:x)" (melon escapes counts them).
  5. Removes the PR's graduated decisions ("D<n> → …" under Decisions) from the decision log
     when it's an issue; a file log is listed for the orchestrator to edit.
  6. After ci.batchAfterSMerges S merges since the last CI that covered main, dispatches CI on
     main. An M/H merge into main resets the count, because its CI ran on a head containing main.
  S: CI runs as for M when the recorded melon check lists checks that couldn't run locally.
  Run it again on a PR that's already merged to finish what an interrupted run skipped: steps
  4–6 run unless the daily log already has the PR's line.
  --ledger   the ledger text; otherwise a "Ledger:" line in the PR body, otherwise the measured
             ledger from session transcripts (melon ledger <pr> --line)
  --dry-run  stop before merging and print what would happen, including which other M/H PRs would
             have to merge main in and run CI again if this one merged first. It informs the
             order; it doesn't block
Exit codes: 0 merged, 1 blocked, 3 waiting for CI.`;

function statePath(config) {
  const common = git(['rev-parse', '--git-common-dir'], { cwd: config.root });
  return join(isAbsolute(common) ? common : join(config.root, common), 'melon-state.json');
}

function readState(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { sMergesSinceMainCi: 0 };
}

/**
 * The daily-log issue that already has a line for #n, if any (recent logs, open or closed). Throws
 * when a line may be one but its author's access couldn't be read: logging again could repeat it.
 */
function loggedOn(config, number) {
  const { label } = record(config, 'dailyLog');
  const logs = ghJson(['issue', 'list', '--state', 'all', '--label', label, '--json', 'number', '--limit', '7']) ?? [];
  const maybe = [];
  const has = (i) => {
    const { records, unread, ignored } = getRecords(i.number, config, new RegExp(`^- #${number} `));
    sayIgnored(ignored);
    maybe.push(...unread);
    return records.length > 0;
  };
  const found = logs.find(has)?.number ?? null;
  if (found === null && maybe.length) throw new Error(`#${number} not logged: ${undecidedText(maybe)}`);
  return found;
}

/** Deletes the PR's branch on origin only; never fails the merge. */
function deleteRemoteBranch(branch, config) {
  if (!branch) return;
  const there = tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], { cwd: config.root });
  if (there.status !== 0) return;
  const r = tryRun('git', ['push', '-q', 'origin', '--delete', branch], { cwd: config.root });
  if (r.status !== 0) console.log(`! Branch ${branch} not deleted on origin (${r.stderr.split('\n')[0]}); delete it by hand.`);
}

/** Runs of the CI workflow on this commit that haven't finished, from any event. Unknown → none. */
function unfinishedRuns(config, sha) {
  try {
    const runs = ghJson(['run', 'list', '--workflow', config.ci.workflow, '--commit', sha, '--json', 'status,event', '--limit', '20']) ?? [];
    return runs.filter((r) => r.status !== 'completed');
  } catch {
    return [];
  }
}

const baseOf = (pr, config) => pr.baseRefName || config.mainBranch;

/** Why the head isn't on top of `branch` as origin has it now, with the fix; null when it is. */
function behind(number, pr, branch, config) {
  const cwd = config.root;
  const f = tryRun('git', ['fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd });
  if (f.status !== 0) return `Blocked: couldn't read ${branch} from origin, the base of #${number} (${f.stderr.split('\n')[0]}). Run again, or change the base: gh pr edit ${number} --base ${config.mainBranch}.`;
  if (tryRun('git', ['merge-base', '--is-ancestor', `origin/${branch}`, pr.headRefOid], { cwd }).status === 0) return null;
  return `Blocked: #${number} doesn't contain the latest ${branch}. In its worktree: git merge origin/${branch}, push, then run again.`;
}

/**
 * Whether the whole suite passed on exactly this commit, for M/H without required CI: a recorded
 * full check with nothing left out, or the newest run of the CI workflow. A failure recorded after
 * the pass outweighs it; a partial pass proves too little either way. `found` says what there is.
 */
function fullCheckOn({ pr, records: posted, unread }, config) {
  const head = pr.headRefOid;
  const checksIn = (list) => list.flatMap((c) => latestCheck([c]) ?? []).filter((r) => head.startsWith(r.sha));
  const complete = (r) => r.result === 'PASS' && /^full:/.test(r.mode) && !/; (not run|skipped):/.test(r.mode);
  const decidingIn = (checks) => checks.findLast((r) => r.result === 'FAIL' || complete(r));
  const passes = (list) => {
    const deciding = decidingIn(checksIn(list));
    return deciding !== undefined && complete(deciding);
  };
  const unsure = undecided(passes, posted, unread);
  const records = checksIn(posted);
  const last = decidingIn(records) ?? records.at(-1);
  if (passes(posted) && !unsure.length) return { ok: true, skippedTests: /skipped tests: ([^;)]+)/.exec(last.mode)?.[1] };
  const found = last ? `recorded: ${last.result} ${last.mode}` : 'none recorded';
  try {
    const runs = ghJson(['run', 'list', '--workflow', config.ci.workflow, '--commit', head, '--json', 'status,conclusion', '--limit', '1']) ?? [];
    return { ok: runs[0]?.status === 'completed' && runs[0].conclusion === 'success', found, unsure };
  } catch (err) {
    return { ok: false, found: `${found}; CI not read: ${err.message.split('\n')[0]}`, unsure };
  }
}

/**
 * For --dry-run: the other M/H PRs whose CI run this merge would waste. They're ready, contain the
 * latest main, and have a run going or passed; once main moves, each merges it in and runs CI again.
 * A fact for whoever decides the order: it never blocks, and a failed read says so.
 */
function printStaleAfter(number, config) {
  const main = config.mainBranch;
  try {
    const stale = listOpenPrs()
      .filter((p) => p.number !== Number(number) && !p.isDraft && !p.labels.includes('parked'))
      .filter((p) => config.ci.requiredFor.includes(tierFromLabels(p.labels).tier))
      // Already behind main (exit 1): this merge costs it nothing new. The gate fetched these heads.
      .filter((p) => tryRun('git', ['merge-base', '--is-ancestor', `origin/${main}`, p.headRefOid], { cwd: config.root }).status !== 1)
      .flatMap((p) => {
        const ci = ciState(getPr(p.number).statusCheckRollup);
        if (ci === 'success') return [`#${p.number} (CI passed)`];
        return ci === 'pending' || unfinishedRuns(config, p.headRefOid).length ? [`#${p.number} (CI running)`] : [];
      });
    if (stale.length) console.log(`! Merging #${number} first makes these merge ${main} in and run CI again: ${stale.join(', ')}. The order is yours.`);
  } catch (err) {
    console.log(`! UNCHECKED: which PRs would need CI again (${err.message.split('\n')[0]})`);
  }
}

function logLine(number, pr, args, config) {
  const summary = impactSummary(pr.body, config.pr.impactLabel) ?? pr.title;
  const ledger = args.flags.ledger ?? bodyLedger(pr.body) ?? measuredLedger(number, config);
  return `- #${number} ${summary} (${ledger})${escapeTags(pr.body)}`;
}

/** Steps 4–6, after the squash-merge. Each is safe to run again. */
function afterMerge(number, pr, { tier, ciRan, line, resumed }, config) {
  deleteRemoteBranch(pr.headRefName, config);
  const already = resumed ? loggedOn(config, number) : null;
  if (already) {
    console.log(`Already logged on #${already}.`);
  } else {
    console.log(`Logged on #${dailyLog(config, line)}.`);
  }
  graduate(pr, config);
  if (already) return 0; // the S-merge count was taken with the log line

  const file = statePath(config);
  const state = readState(file);
  const toMain = baseOf(pr, config) === config.mainBranch;
  if (ciRan && toMain) {
    state.sMergesSinceMainCi = 0;
  } else if (tier === 's' || toMain) { // an M/H merge to another branch says nothing about main
    state.sMergesSinceMainCi += 1;
    if (state.sMergesSinceMainCi >= config.ci.batchAfterSMerges) {
      gh(['workflow', 'run', config.ci.workflow, '--ref', config.mainBranch]);
      console.log(`Dispatched CI on ${config.mainBranch} after ${state.sMergesSinceMainCi} S merges. If it fails, revert the suspect merge.`);
      state.sMergesSinceMainCi = 0;
    } else {
      console.log(`S merges since CI covered ${config.mainBranch}: ${state.sMergesSinceMainCi}/${config.ci.batchAfterSMerges}.`);
    }
  }
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  console.log(`Done: #${number} (tier:${tier}).`);
  return 0;
}

function dailyLog(config, line) {
  const { label, titlePrefix } = record(config, 'dailyLog');
  const title = `${titlePrefix}${localDate(new Date(), config.timeZone)}`;
  const open = ghJson(['issue', 'list', '--state', 'open', '--label', label, '--json', 'number,title', '--limit', '50']);
  let today = open.find((i) => i.title === title);
  if (!today) {
    const url = gh(['issue', 'create', '--title', title, '--label', label, '--body', `Merges on ${title.slice(titlePrefix.length)} (${config.timeZone}). One comment per merge.`]);
    today = { number: Number(url.split('/').pop()), title };
  }
  for (const old of open.filter((i) => i.number !== today.number)) gh(['issue', 'close', String(old.number)]);
  comment('issue', today.number, `${line}\n\n${config.signature}`);
  return today.number;
}

export function main(args, config) {
  const number = args.positional[0];
  if (!number) {
    console.log(help);
    return 2;
  }
  // Already merged (an earlier run stopped part-way): finish steps 4–6 instead of failing the gate.
  const current = getPr(number);
  if (current.state === 'MERGED') {
    const tier = tierFromLabels(current.labels).tier ?? 's';
    if (args.flags['dry-run']) {
      console.log(`Dry run: #${number} is merged; would finish logging and graduation.`);
      return 0;
    }
    console.log(`#${number} is already merged; finishing the steps after the merge.`);
    return afterMerge(number, current, { tier, ciRan: config.ci.requiredFor.includes(tier), line: logLine(number, current, args, config), resumed: true }, config);
  }

  const gate = evaluate(number, config);
  for (const x of gate.results.filter((r) => !r.ok || r.warn)) console.log(`${x.ok ? '!' : '✗'} ${x.name} — ${x.detail}`);
  if (!gate.ok) {
    console.log(`Blocked: gate failed for #${number}. Run \`melon gate ${number}\` for the full list.`);
    return 1;
  }
  const { pr, tier } = gate;
  const main = config.mainBranch;
  if (args.flags['dry-run']) printStaleAfter(number, config);
  const needsCi = config.ci.requiredFor.includes(tier) || gate.ciNeeded;

  // What was checked must be what lands: the head on top of its base's tip. S that needs CI: of main.
  const under = tier !== 's' ? baseOf(pr, config) : needsCi ? main : null;
  const blocked = under && behind(number, pr, under, config);
  if (blocked) {
    console.log(blocked);
    return 1;
  }
  if (tier !== 's' && !needsCi) {
    const full = fullCheckOn(gate, config);
    if (!full.ok && full.unsure.length) {
      console.log(`Blocked: ${undecidedText(full.unsure)}.`);
      return 1;
    }
    if (!full.ok) {
      const fix = config.checks.length
        ? `In its worktree: melon check --full --record ${number}, then run again.`
        : 'melon.config.json has no checks to run: add them, or get CI to pass on this head.';
      console.log(`Blocked: no full check for #${number} at ${pr.headRefOid.slice(0, 9)} (${full.found}). ${fix}`);
      return 1;
    }
    if (full.skippedTests) console.log(`! in the recorded full check, tests skipped themselves: ${full.skippedTests}`);
  }

  if (needsCi) {
    if (pr.isDraft) {
      if (args.flags['dry-run']) {
        console.log(`Dry run: would mark #${number} ready (starts CI) and wait.`);
        return 3;
      }
      gh(['pr', 'ready', String(number)]);
      console.log(`Marked #${number} ready; CI starts on ${pr.headRefOid.slice(0, 9)}. Run \`melon merge ${number}\` again when it finishes.`);
      return 3;
    }
    const ci = ciState(pr.statusCheckRollup);
    if (ci === 'none') {
      // A ready PR gets no new run on push (CI fires on ready_for_review), e.g. after merging main in.
      // A run can be on the head without being on the PR yet (just queued), or ever (a dispatched
      // run isn't part of the PR's checks): starting another would cancel it, so wait for it.
      const running = unfinishedRuns(config, pr.headRefOid);
      if (running.length) {
        console.log(`CI is still running on ${pr.headRefOid.slice(0, 9)} (${running.map((r) => r.event).join(', ')}). Run again when it finishes.`);
        return 3;
      }
      // Draft and back fires ready_for_review: a run the PR's checks (and branch protection) see.
      if (args.flags['dry-run']) {
        console.log(`Dry run: would mark #${number} draft and ready again (starts CI) and wait.`);
        return 3;
      }
      gh(['pr', 'ready', String(number), '--undo']);
      gh(['pr', 'ready', String(number)]);
      console.log(
        `No CI run on ${pr.headRefOid.slice(0, 9)}: marked #${number} draft and ready again, which starts CI. Run \`melon merge ${number}\` again when it finishes.`,
      );
      return 3;
    }
    if (ci === 'pending') {
      console.log(`CI is still running on ${pr.headRefOid.slice(0, 9)}. Run again when it finishes.`);
      return 3;
    }
    if (ci === 'failure') {
      if (!args.flags['dry-run']) gh(['pr', 'ready', String(number), '--undo']);
      console.log(`Blocked: CI failed on #${number}; it is back in draft for the builder.`);
      return 1;
    }
  } else if (pr.isDraft && !args.flags['dry-run']) {
    // GitHub can't merge drafts. S-tier CI workflows skip `tier:s` (see examples/ci-path-filters.md).
    gh(['pr', 'ready', String(number)]);
  }

  const line = logLine(number, pr, args, config);

  if (args.flags['dry-run']) {
    console.log(`Dry run: would squash-merge #${number} (tier:${tier}) at ${pr.headRefOid.slice(0, 9)} and log:\n${line}`);
    return 0;
  }

  // The base may have moved since: read it again, as late as possible (GitHub pins only the head).
  const moved = under && behind(number, pr, under, config);
  if (moved) {
    console.log(moved);
    return 1;
  }
  gh(['pr', 'merge', String(number), '--squash', '--match-head-commit', pr.headRefOid, '--subject', `${pr.title} (#${number})`]);
  console.log(`Merged #${number} (tier:${tier}).`);
  return afterMerge(number, pr, { tier, ciRan: needsCi, line, resumed: false }, config);
}
