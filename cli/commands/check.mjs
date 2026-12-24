// melon check: run the checks for what changed, keep full logs on disk, print only failures.
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { comment } from '../lib/github.mjs';
import { affectedPlan } from '../lib/affected.mjs';
import { failureExcerpt, selectChecks } from '../lib/rules.mjs';
import { git, run, tryRun } from '../lib/sh.mjs';
import { skippedTests } from '../lib/skips.mjs';

export const help = `melon check [--full | --affected] [--only <a,b>] [--skip <a,b>] [--keep-going] [--record <pr>] [--list] [--no-lock]
  Runs the configured checks whose paths match the files changed since the merge base with
  main (committed and uncommitted). Full output goes to .melon/logs/<check>.log; only failing
  lines are printed. A check with \`needs\` (a shell probe, e.g. "docker info") that fails here is
  reported as not run, never as a pass. One check runs at a time per user on this machine: a
  second one waits for the lock (~/.melon/check.lock) and says who holds it. The last line is always the result:
  "melon check: PASS|FAIL|INCOMPLETE (…)". Don't pipe the output; it's already short.
  Tests that skipped themselves are counted from the runner's summary (Vitest, Jest, node --test),
  shown beside the check, in the result line and in the record. They fail a check only when it sets
  \`failOnSkip\`; there, a run whose summary can't be read fails too.
  --full         run every check
  --affected     the pre-push run for M/H, whose evidence is CI: each selected check with an
                 \`affected\` command runs it for the changed packages only (\`{packages}\`: the
                 nearest dirs with a package.json, within the root's workspaces when declared; a
                 changed file at the root or in no package runs that check's full \`run\`). Checks
                 without one run as usual; \`ciOnly\` checks are "left to CI", never passed, unless
                 --only names them. The result line ends with "affected: <packages>". Not with
                 --full; not with --record (S evidence is the path-selected run, not a narrower one)
  --only <a,b>   run exactly these checks (by name), whatever changed; the record's mode is
                 "only", and the rest of the selection is listed as skipped
  --skip <a,b>   run the selection (or the --only list) minus these, listed as skipped. A skipped
                 check counts as not run: an S PR recorded with one gets CI at merge. Unknown or
                 missing names are an error.
  --keep-going   don't stop at the first failure
  --record <pr>  with a clean tree, post "MELON CHECK: PASS @ <sha>" on the PR (S-tier evidence
                 for melon gate). Checks that couldn't run, or were skipped, are listed in it, and
                 melon merge then runs CI for the PR instead of trusting the local run. On a
                 failure it posts "MELON CHECK: FAIL @ <sha>" naming the failing checks; the gate
                 never accepts it. Their output stays local unless check.recordExcerpt is true,
                 which adds an indented, bounded excerpt.
  Check names may not contain , ; ( ) or a line break (they would break the record): exit 2.
  --list         print which checks would run, and why, without running them
  --no-lock      don't wait for, or take, the machine-wide lock`;

// One lock per user, shared by every repo's checks on the machine, so suites don't run at once
// and time out under each other's load. Holds { pid, repo, started, boot }; stale once the pid is gone.
// In the user's home as the system records it: TMPDIR and HOME can differ between sessions, which
// would then not see each other's lock, and temp folders get cleaned. MELON_LOCK_DIR moves it (tests).
export const lockPath = () => join(process.env.MELON_LOCK_DIR || join(userHome(), '.melon'), 'check.lock');

const userHome = () => {
  try {
    return userInfo().homedir;
  } catch {
    return homedir(); // a user id with no account entry, as in some containers
  }
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/**
 * Which start of the machine this is, or null where the system doesn't say. The lock outlives a
 * restart, when its pid may belong to something else. Clocks can't tell: they get set.
 */
export function bootId() {
  try {
    if (process.platform === 'linux') return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null;
    if (process.platform === 'darwin') return run('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']) || null;
  } catch {}
  return null;
}

/** The lock's holder; null when there's no lock, {} when the file names nobody (empty, cut short). */
function readLock(path) {
  try {
    const holder = JSON.parse(readFileSync(path, 'utf8'));
    return holder?.pid > 0 ? holder : {};
  } catch (e) {
    return e.code === 'ENOENT' ? null : {};
  }
}

/** What to say when taking over from this holder, or null while it may be running. */
function deadHolder(holder, path, boot) {
  if (!holder.pid) return `took over the melon check lock ${path}, which names no holder`;
  const who = `took over the melon check lock of pid ${holder.pid} (${holder.repo})`;
  if (!alive(holder.pid)) return `${who}, which is gone`;
  return holder.boot && boot && holder.boot !== boot ? `${who}, from before the machine restarted` : null;
}

/**
 * Removes a dead holder's lock. Several waiters can see the same one, and a slow one would remove
 * the lock a faster one has just taken: so one at a time, under a second link, reading it again.
 * False when another process has that link. One killed right here leaves it behind; it isn't
 * cleared by guessing, which would be the same race again.
 */
function removeDead(path, mine, boot) {
  const guard = `${path}.takeover`;
  try {
    linkSync(mine, guard);
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
  let said = null;
  try {
    const holder = readLock(path);
    said = holder && deadHolder(holder, path, boot);
    if (said) unlinkSync(path);
  } finally {
    unlinkSync(guard);
  }
  if (said) console.log(said);
  return true;
}

// Tries in a row (half a second apart) before a file that names no holder, or a guard that stays, counts.
const TRIES = 5;

async function acquireLock(repo) {
  const boot = bootId();
  const path = lockPath();
  const mine = `${path}.${process.pid}`;
  // Installed before the lock can appear: a signal that finds no handler takes the default
  // action, which skips release and leaves the lock (and our temp file) behind.
  const release = () => {
    try {
      unlinkSync(mine);
    } catch {}
    try {
      if (JSON.parse(readFileSync(path, 'utf8')).pid === process.pid) unlinkSync(path);
    } catch {}
  };
  process.on('exit', release);
  // Signal handlers keep node alive past a running check; it then sees the signal and stops.
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  process.once('SIGHUP', () => process.exit(129)); // the terminal closed
  // The lock only spares the machine, so a home that can't hold it doesn't stop the checks.
  const unlocked = (e) => console.log(`! no lock: can't write ${path} (${e.code}); this check may overlap with others`);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(mine, JSON.stringify({ pid: process.pid, repo, started: new Date().toISOString(), boot }));
  } catch (e) {
    return unlocked(e);
  }
  let announced = false;
  let nameless = 0;
  let guarded = 0;
  try {
    for (;;) {
      try {
        linkSync(mine, path); // atomic: the lock appears with its content, or not at all
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') return unlocked(e);
      }
      const holder = readLock(path); // null: released since our link, so just retry
      nameless = holder && !holder.pid ? nameless + 1 : 0;
      if (holder && deadHolder(holder, path, boot) && (holder.pid || nameless >= TRIES)) {
        try {
          if (removeDead(path, mine, boot)) continue;
        } catch (e) {
          return unlocked(e);
        }
        guarded += 1;
        if (guarded === TRIES) console.log(`waiting: a take-over of the melon check lock was cut short. Delete ${path}.takeover to continue; it's safe when every running melon check is showing this message`);
      } else {
        guarded = 0;
      }
      if (holder?.pid && !announced && !guarded) {
        console.log(`waiting for melon check in ${holder.repo} (pid ${holder.pid}, since ${holder.started})`);
        announced = true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    unlinkSync(mine);
  }
}

export function changedPaths(config) {
  const main = config.mainBranch;
  const base = tryRun('git', ['merge-base', 'HEAD', `origin/${main}`], { cwd: config.root });
  const committed = base.status === 0 ? git(['diff', '--name-only', base.stdout, 'HEAD'], { cwd: config.root }) : '';
  const dirty = git(['status', '--porcelain', '--untracked-files=all'], { cwd: config.root });
  const uncommitted = dirty
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).split(' -> ').pop());
  return { paths: [...new Set([...committed.split('\n').filter(Boolean), ...uncommitted])], dirty: dirty.length > 0 };
}

/** `--only`/`--skip` as a list of check names; null when absent. */
function names(args, flag, known) {
  const v = args.flags[flag];
  if (v === undefined) return null;
  if (v === true || v === '') throw new Error(`--${flag} needs check names: --${flag} <a,b>`);
  const list = String(v).split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = list.filter((n) => !known.includes(n));
  if (unknown.length) throw new Error(`unknown check(s) for --${flag}: ${unknown.join(', ')} (configured: ${known.join(', ') || 'none'})`);
  return list;
}

/**
 * The failure excerpts for a FAIL record, every line indented: a code block in markdown, and no
 * line starts with a marker the gate reads (a check's own output may print MELON CHECK, TEST PLAN…).
 * Bounded well under GitHub's 65536-char comment limit.
 */
export function boundedExcerpt(excerpts, maxChars = 4000) {
  let text = excerpts.join('\n\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n… (cut; full logs in .melon/logs/)`;
  return text.replace(/^/gm, '    ');
}

/** Characters that would break the MELON CHECK record the gate parses. */
// Line breaks include \r, U+2028 and U+2029: JS's multiline ^ starts a line after each.
const BAD_NAME = /[,;()\r\n\u2028\u2029]/;

/** A name with every line break visible. */
const quoted = (n) => JSON.stringify(String(n)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export async function main(args, config) {
  const bad = config.checks.map((c) => c.name).filter((n) => BAD_NAME.test(String(n)));
  if (bad.length) {
    console.log(`check name(s) ${bad.map(quoted).join(', ')} contain , ; ( ) or a line break, which break the MELON CHECK record; rename them in melon.config.json`);
    return 2;
  }
  const full = args.flags.full === true;
  const affected = args.flags.affected === true;
  if (affected && full) {
    console.log('--affected and --full contradict each other: pick one');
    return 2;
  }
  if (affected && args.flags.record) {
    console.log('--affected is not recorded: S evidence is `melon check --record` (the path-selected checks in full), and M/H evidence is CI');
    return 2;
  }
  const { paths, dirty } = changedPaths(config);
  const selected = selectChecks(config.checks, paths, { full, docsOnlyGlobs: config.docsOnly });
  let only, skip;
  try {
    const known = config.checks.map((c) => c.name);
    only = names(args, 'only', known);
    skip = names(args, 'skip', known);
  } catch (e) {
    console.log(e.message);
    return 2;
  }
  const checks = (only ? config.checks.filter((c) => only.includes(c.name)) : selected).filter((c) => !skip?.includes(c.name));
  // Selected (by paths or --full) but left out by choice: never a pass, so recorded like not run.
  const skippedByChoice = selected.filter((c) => !checks.includes(c)).map((c) => c.name);
  const skipNote = skippedByChoice.length ? `skipped: ${skippedByChoice.join(', ')}` : '';
  // --affected: a narrower command per check, and ciOnly checks handed to CI (never a pass).
  const plan = affected ? affectedPlan(config.root, checks, paths, { keep: only ?? [] }) : null;
  const toRun = plan ? plan.run.map((p) => p.check) : checks;
  const commandOf = (c) => plan?.run.find((p) => p.check === c).command ?? c.run;
  const leftNote = plan?.leftToCi.length ? `left to CI: ${plan.leftToCi.join(', ')}` : '';
  const modeNote = plan ? [`affected: ${plan.packages.join(' ') || 'no package'}`, leftNote].filter(Boolean).join('; ') : '';

  if (args.flags.list && plan) {
    console.log(`${paths.length} changed path(s); ${modeNote}. Would run:${toRun.length ? '' : ' nothing'}`);
    for (const p of plan.run) console.log(`  ${p.check.name}: ${p.command}${p.full ? `  (full: ${p.full})` : ''}`);
    if (skipNote) console.log(`  ${skipNote}`);
    return 0;
  }
  if (args.flags.list) {
    console.log(`${paths.length} changed path(s). Would run: ${checks.map((c) => c.name).join(', ') || 'nothing'}${skipNote ? `; ${skipNote}` : ''}`);
    return 0;
  }
  if (checks.length === 0 && !skippedByChoice.length) {
    console.log(paths.length === 0 ? 'No changes against main; nothing to check (use --full).' : 'No check matches the changed paths.');
    console.log('melon check: PASS (nothing to run)');
    return 0;
  }

  if (!args.flags['no-lock']) await acquireLock(config.root);
  const logDir = join(config.root, '.melon', 'logs');
  mkdirSync(logDir, { recursive: true });
  const results = [];
  const excerpts = [];
  for (const c of plan?.leftToCi ?? []) console.log(`– ${c} left to CI`);
  for (const c of toRun) {
    if (c.needs) {
      const probe = spawnSync(c.needs, { cwd: config.root, shell: true, encoding: 'utf8', env: process.env });
      if (probe.status !== 0) {
        results.push({ name: c.name, ok: null });
        console.log(`– ${c.name} not run: \`${c.needs}\` fails here`);
        continue;
      }
    }
    const whyFull = plan?.run.find((p) => p.check === c).full;
    if (whyFull) console.log(`  ${c.name}: full run (${whyFull})`);
    const started = Date.now();
    const r = spawnSync(commandOf(c), { cwd: config.root, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: process.env });
    const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    // Encoded, so a name with / (or ..) stays one file in the log dir.
    const log = join(logDir, `${encodeURIComponent(c.name)}.log`);
    writeFileSync(log, output);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const skips = skippedTests(output);
    const skipFail = r.status !== 0 || c.failOnSkip !== true || skips === 0 ? null : skips === null ? 'failOnSkip: no test summary found in the output, so skipped tests can\'t be ruled out' : `failOnSkip: ${skips} test(s) skipped`;
    const ok = r.status === 0 && !skipFail;
    results.push({ name: c.name, ok, skips });
    console.log(`${ok ? '✓' : '✗'} ${c.name} (${secs}s)${skips ? ` — ${skips} test(s) skipped` : ''}`);
    if (skipFail) {
      excerpts.push(`${c.name}:\n${skipFail}`);
      console.log(`    ${skipFail}\n    full log: ${log}`);
      if (!args.flags['keep-going']) break;
    } else if (!ok) {
      const excerpt = failureExcerpt(output);
      excerpts.push(`${c.name}:\n${failureExcerpt(output, { max: 15, tail: 15 })}`);
      console.log(excerpt.replace(/^/gm, '    '));
      console.log(`    full log: ${log}`);
      if (!args.flags['keep-going'] || r.signal) break;
    }
  }

  const failed = results.filter((r) => r.ok === false).map((r) => r.name);
  const ran = results.filter((r) => r.ok !== null).map((r) => r.name);
  const notRun = results.filter((r) => r.ok === null).map((r) => r.name);
  const selfSkipped = results.filter((r) => r.skips).map((r) => `${r.name} ${r.skips}`);
  const testsNote = selfSkipped.length ? `skipped tests: ${selfSkipped.join(', ')}` : '';
  const passed = failed.length === 0 && results.length === toRun.length;
  const stopped = toRun.slice(results.length).map((c) => c.name);
  if (stopped.length) console.log(`(${stopped.length} later check(s) not run; --keep-going runs them)`);

  if (args.flags.record) {
    if (dirty) {
      console.log('Not recorded: uncommitted changes. Commit, then run again with --record.');
    } else {
      const sha = git(['rev-parse', 'HEAD'], { cwd: config.root });
      const mode = only ? 'only' : full ? 'full' : 'changed';
      const missing = [...notRun, ...stopped];
      const parts = [
        `${mode}: ${ran.join(', ') || 'none'}`,
        failed.length && `failed: ${failed.join(', ')}`,
        missing.length && `not run: ${missing.join(', ')}`,
        skipNote,
        testsNote,
      ].filter(Boolean);
      const load = `load ${loadavg()[0].toFixed(2)} on ${cpus().length} cpus`;
      // A FAIL record is evidence of the failure; the gate accepts only PASS. Output can carry
      // secrets, so it's posted only when the repo opts in; the console above already has it.
      const detail = passed
        ? ''
        : config.check.recordExcerpt === true
          ? `\n\n${boundedExcerpt(excerpts)}`
          : '\n\nOutput not posted: check.recordExcerpt is off. Run melon check locally, or see .melon/logs/.';
      comment('pr', args.flags.record, `MELON CHECK: ${passed ? 'PASS' : 'FAIL'} @ ${sha} (${parts.join('; ')}) ${load}${detail}\n\n[melon]`);
      const ci = passed && (notRun.length || skipNote) ? ` (${[notRun.length && `not run: ${notRun.join(', ')}`, skipNote].filter(Boolean).join('; ')}; melon merge will run CI)` : '';
      console.log(`Recorded ${passed ? 'PASS' : 'FAIL'} on PR #${args.flags.record} @ ${sha.slice(0, 9)}${ci}.`);
    }
  }
  // Always last, so a piped tail still shows the result.
  const also = [skipNote, testsNote, modeNote].filter(Boolean).map((n) => `; ${n}`).join('');
  const mode = modeNote ? `; ${modeNote}` : '';
  if (failed.length) console.log(`melon check: FAIL (${failed.join(', ')}${mode})`);
  else if (stopped.length) console.log(`melon check: FAIL (stopped; ${stopped.length} not run${mode})`);
  else if (notRun.length) console.log(`melon check: INCOMPLETE (${ran.length} passed; not run here: ${notRun.join(', ')}${also})`);
  else console.log(`melon check: PASS (${ran.length} run${also})`);
  return passed ? 0 : 1;
}
