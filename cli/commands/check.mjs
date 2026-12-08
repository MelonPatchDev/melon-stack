// melon check: run the checks for what changed, keep full logs on disk, print only failures.
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { comment } from '../lib/github.mjs';
import { failureExcerpt, selectChecks } from '../lib/rules.mjs';
import { git, tryRun } from '../lib/sh.mjs';

export const help = `melon check [--full] [--keep-going] [--record <pr>] [--list] [--no-lock]
  Runs the configured checks whose paths match the files changed since the merge base with
  main (committed and uncommitted). Full output goes to .melon/logs/<check>.log; only failing
  lines are printed. A check with \`needs\` (a shell probe, e.g. "docker info") that fails here is
  reported as not run, never as a pass. One check runs at a time per user on this machine: a
  second one waits for the lock (in the temp dir) and says who holds it. The last line is always the result:
  "melon check: PASS|FAIL|INCOMPLETE (…)". Don't pipe the output; it's already short.
  --full         run every check
  --keep-going   don't stop at the first failure
  --record <pr>  on a pass with a clean tree, post "MELON CHECK: PASS @ <sha>" on the PR
                 (S-tier evidence for melon gate). Checks that couldn't run are listed in it, and
                 melon merge then runs CI for the PR instead of trusting the local run.
  --list         print which checks would run, and why, without running them
  --no-lock      don't wait for, or take, the machine-wide lock`;

// One lock per user, shared by every repo's checks on the machine, so suites don't run at once
// and time out under each other's load. Holds { pid, repo, started }; stale once the pid is gone.
const lockPath = () => join(tmpdir(), `melon-check-${process.getuid?.() ?? 'user'}.lock`);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

async function acquireLock(repo) {
  const path = lockPath();
  const mine = `${path}.${process.pid}`;
  writeFileSync(mine, JSON.stringify({ pid: process.pid, repo, started: new Date().toISOString() }));
  let announced = false;
  try {
    for (;;) {
      try {
        linkSync(mine, path); // atomic: the lock appears with its content, or not at all
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      let holder = null;
      try {
        holder = JSON.parse(readFileSync(path, 'utf8'));
      } catch {} // released between our link and our read: just retry
      if (holder && !alive(holder.pid)) {
        console.log(`took over the melon check lock of pid ${holder.pid} (${holder.repo}), which is gone`);
        try {
          unlinkSync(path);
        } catch {}
        continue;
      }
      if (holder && !announced) {
        console.log(`waiting for melon check in ${holder.repo} (pid ${holder.pid}, since ${holder.started})`);
        announced = true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    unlinkSync(mine);
  }
  const release = () => {
    try {
      if (JSON.parse(readFileSync(path, 'utf8')).pid === process.pid) unlinkSync(path);
    } catch {}
  };
  process.on('exit', release);
  // Signal handlers keep node alive past a running check; it then sees the signal and stops.
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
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

export async function main(args, config) {
  const full = args.flags.full === true;
  const { paths, dirty } = changedPaths(config);
  const checks = selectChecks(config.checks, paths, { full, docsOnlyGlobs: config.docsOnly });

  if (args.flags.list) {
    console.log(`${paths.length} changed path(s). Would run: ${checks.map((c) => c.name).join(', ') || 'nothing'}`);
    return 0;
  }
  if (checks.length === 0) {
    console.log(paths.length === 0 ? 'No changes against main; nothing to check (use --full).' : 'No check matches the changed paths.');
    console.log('melon check: PASS (nothing to run)');
    return 0;
  }

  if (!args.flags['no-lock']) await acquireLock(config.root);
  const logDir = join(config.root, '.melon', 'logs');
  mkdirSync(logDir, { recursive: true });
  const results = [];
  for (const c of checks) {
    if (c.needs) {
      const probe = spawnSync(c.needs, { cwd: config.root, shell: true, encoding: 'utf8', env: process.env });
      if (probe.status !== 0) {
        results.push({ name: c.name, ok: null });
        console.log(`– ${c.name} not run: \`${c.needs}\` fails here`);
        continue;
      }
    }
    const started = Date.now();
    const r = spawnSync(c.run, { cwd: config.root, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: process.env });
    const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const log = join(logDir, `${c.name}.log`);
    writeFileSync(log, output);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const ok = r.status === 0;
    results.push({ name: c.name, ok });
    console.log(`${ok ? '✓' : '✗'} ${c.name} (${secs}s)`);
    if (!ok) {
      console.log(failureExcerpt(output).replace(/^/gm, '    '));
      console.log(`    full log: ${log}`);
      if (!args.flags['keep-going'] || r.signal) break;
    }
  }

  const failed = results.filter((r) => r.ok === false).map((r) => r.name);
  const ran = results.filter((r) => r.ok !== null).map((r) => r.name);
  const notRun = results.filter((r) => r.ok === null).map((r) => r.name);
  const passed = failed.length === 0 && results.length === checks.length;
  const skipped = checks.length - results.length;
  if (skipped > 0) console.log(`(${skipped} later check(s) not run; --keep-going runs them)`);

  if (args.flags.record) {
    if (!passed) {
      console.log('Not recorded: checks failed.');
    } else if (dirty) {
      console.log('Not recorded: uncommitted changes. Commit, then run again with --record.');
    } else {
      const sha = git(['rev-parse', 'HEAD'], { cwd: config.root });
      const mode = full ? 'full' : 'changed';
      const missed = notRun.length ? `; not run: ${notRun.join(', ')}` : '';
      const load = `load ${loadavg()[0].toFixed(2)} on ${cpus().length} cpus`;
      comment('pr', args.flags.record, `MELON CHECK: PASS @ ${sha} (${mode}: ${ran.join(', ') || 'none'}${missed}) ${load}\n\n[melon]`);
      console.log(`Recorded on PR #${args.flags.record} @ ${sha.slice(0, 9)}${notRun.length ? ` (not run: ${notRun.join(', ')}; melon merge will run CI)` : ''}.`);
    }
  }
  // Always last, so a piped tail still shows the result.
  if (failed.length) console.log(`melon check: FAIL (${failed.join(', ')})`);
  else if (skipped) console.log(`melon check: FAIL (stopped; ${skipped} not run)`);
  else if (notRun.length) console.log(`melon check: INCOMPLETE (${ran.length} passed; not run here: ${notRun.join(', ')})`);
  else console.log(`melon check: PASS (${ran.length} run)`);
  return passed ? 0 : 1;
}
