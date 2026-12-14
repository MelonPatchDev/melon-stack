#!/usr/bin/env node
// The plugin's Claude Code hooks: one thin adapter per event. Each reads the host's stdin JSON,
// runs the melon CLI beside it (cli/melon.mjs) in the input's cwd, and maps the result to the
// host's mechanism: exit 0 says nothing; exit 2 puts the message on stderr (blocks the Agent call
// on PreToolUse; shows it to Claude after the tool ran on PostToolUse). The logic stays in the CLI,
// so a host without hooks runs the same commands. Usage: melon-hook.mjs launch|commit|session
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findConfig } from '../cli/lib/config.mjs';
import { attribute } from '../cli/lib/ledger.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'cli', 'melon.mjs');
const CARD = join(here, '..', 'skills', 'melon-mode', 'cards', 'orchestrator.md');
const AGENTS = { 'melon-stack:melon-builder': 'builder', 'melon-stack:melon-reviewer': 'reviewer' };
// SessionStart output is capped at 10,000 characters by the host; stay well under it.
export const SESSION_MAX = 9000;

const firstLine = (s) => String(s ?? '').trim().split('\n')[0];

function melon(cwd, args, timeout) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout });
  const why = r.error ? `${r.error.code ?? r.error.message}` : r.signal ? `killed by ${r.signal}` : null;
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), why };
}

/**
 * Any command with `commit` as a word of its own (not `commit-tree`, `--commit…`). Shell can't be
 * parsed by a regex (`git -C "a b"`, `/usr/bin/git`, `env X=1 git`…), so this over-fires on purpose:
 * an extra check costs a silent read, a missed one is the gap this hook closes (#57).
 */
export function isCommit(command) {
  return /(?<![\w-])commit(?![\w-])/.test(String(command ?? ''));
}

/**
 * The subagent's own transcript. In a subagent's hook, transcript_path is the main session's
 * (<projects>/<dir>/<session>.jsonl); its own is <session>/subagents/agent-<id>.jsonl beside it.
 * agent_id comes with or without the "agent-" prefix. Returns { file } or { why }.
 */
export function ownTranscript({ transcript_path: main, session_id: session, agent_id: agent }) {
  const id = String(agent ?? '').replace(/^agent-/, '');
  if (!id) return { why: 'no agent_id in the hook input' };
  if (!main) return { why: 'no transcript_path in the hook input' };
  const name = `agent-${id}.jsonl`;
  const candidates = [
    basename(main) === name ? main : null,
    join(main.replace(/\.jsonl$/, ''), 'subagents', name),
    session ? join(dirname(main), session, 'subagents', name) : null,
  ].filter(Boolean);
  const file = candidates.find((f) => existsSync(f));
  return file ? { file } : { why: `no transcript at ${candidates.join(' or ')}` };
}

function launch(input) {
  const type = input.tool_input?.subagent_type;
  const role = AGENTS[String(type ?? '').toLowerCase()];
  if (!role) return { code: 0 };
  if (!findConfig(input.cwd)) {
    return { code: 2, err: `UNCHECKED: no melon.config.json at or above ${input.cwd}; cd into the repo, then launch` };
  }
  const description = String(input.tool_input?.description ?? '');
  const { issues, role: named } = attribute({ description });
  if (issues.length !== 1 || named !== role) {
    const n = issues.length === 1 ? issues[0] : '<issue>';
    return { code: 2, err: `Launch refused: a ${type} needs the description "${role} #${n}" (got "${description}"). melon launch ${n} --role ${role} prints it.` };
  }
  const r = melon(input.cwd, ['launch', String(issues[0]), '--role', role, '--check']);
  if (r.code === 0 && !r.why) return { code: 0 };
  return { code: 2, err: r.out || `launch UNCHECKED: melon launch --check ${r.why ?? `exited ${r.code}`}. Not a pass: launch again.` };
}

function commit(input) {
  if (String(input.agent_type ?? '').toLowerCase() !== 'melon-stack:melon-builder' || !isCommit(input.tool_input?.command)) return { code: 0 };
  if (!findConfig(input.cwd)) return { code: 0 };
  const own = ownTranscript(input);
  if (!own.file) return { code: 2, err: `context UNCHECKED: ${own.why}. Run melon context <issue> yourself at this milestone.` };
  const r = melon(input.cwd, ['context', '--transcript', own.file, '--quiet']);
  if (r.code === 0 && !r.why) return { code: 0 };
  return { code: 2, err: r.out || `context UNCHECKED: melon context ${r.why ?? `exited ${r.code}`}.` };
}

function session(input) {
  if (input.agent_id || !findConfig(input.cwd)) return { code: 0 };
  const branch = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: input.cwd, encoding: 'utf8' });
  if (branch.status === 0 && /^\d+-/.test(branch.stdout.trim())) return { code: 0 };
  const card = readFileSync(CARD, 'utf8').trim();
  const r = melon(input.cwd, ['status', '--short'], 40_000);
  const state = r.code === 0 && !r.why ? r.out : `state UNCHECKED: ${firstLine(r.out) || r.why || `exit ${r.code}`}; run melon status`;
  let text = `${card}\n\n${state}\n`;
  if (text.length > SESSION_MAX) text = `${text.slice(0, SESSION_MAX - 40)}\n… cut; run melon status\n`;
  return { code: 0, out: text };
}

const MODES = { launch, commit, session };

function run(mode, raw) {
  if (!MODES[mode]) return { code: 2, err: `melon-hook: unknown mode "${mode}" (launch|commit|session)` };
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return { code: 2, err: `melon-hook ${mode} UNCHECKED: the hook input isn't JSON. Not a pass.` };
  }
  if (process.env.MELON_HOOK_DUMP) appendFileSync(process.env.MELON_HOOK_DUMP, `${JSON.stringify({ mode, input })}\n`);
  input.cwd ??= process.cwd();
  return MODES[mode](input);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let r;
  try {
    r = run(process.argv[2], readFileSync(0, 'utf8'));
  } catch (err) {
    r = { code: 2, err: `melon-hook ${process.argv[2]} UNCHECKED: ${firstLine(err.message)}. Not a pass.` };
  }
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exit(r.code);
}
