// Real token use from Claude Code session transcripts (~/.claude/projects). Each API call's usage
// is logged on the assistant entries; one call can appear on several entries (one per content
// block), so calls are de-duplicated by message id.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { repoFinder } from './whose.mjs';

// Input-equivalent weights (Anthropic API list pricing relative to the model's own base input):
// 5-minute cache writes 1.25x, 1-hour cache writes 2x, output 5x, cache reads by model (below).
// Base prices differ between models, so totals that mix models aren't proportional to dollars.
// Subscription usage limits may weight differently; the raw counts are reported alongside.
export const WEIGHTS = { input: 1, write5m: 1.25, write1h: 2, output: 5 };

/** Cache reads relative to base input. A model not listed here gets the standard 0.1x. */
const READ_WEIGHTS = [
  [/claude-(?:fable|mythos)-5-[12]\b/, 0.025],
  [/claude-(?:opus|sonnet)-5-[56]\b/, 0.05],
];
export const readWeight = (model) => READ_WEIGHTS.find(([re]) => re.test(model ?? ''))?.[1] ?? 0.1;

/**
 * Claude Code's project directory name for a path: every character other than an ASCII letter or
 * digit becomes "-" ("/Volumes/2tb_ssd/my.repo" → "-Volumes-2tb-ssd-my-repo").
 */
export const encodeProjectDir = (path) => path.replace(/[^a-zA-Z0-9]/g, '-');

/** Where Claude Code keeps transcripts. */
export const PROJECTS = join(homedir(), '.claude', 'projects');

// Skills a session ran, by Skill tool call or typed slash command ("/melon-stack:melon-concept").
const SKILL_USE = /"name":"Skill","input":\{"skill":"(?:[\w-]+:)?([\w-]+)"|<command-name>\/(?:[\w-]+:)?([\w-]+)<\/command-name>/g;

// readEq is `read` already weighted, call by call, because one transcript can span models.
export const COUNTS = ['calls', 'input', 'write5m', 'write1h', 'read', 'readEq', 'output'];
export const zero = () => ({ ...Object.fromEntries(COUNTS.map((k) => [k, 0])), peak: 0 });

/** A file's lines, read in chunks: a transcript can be hundreds of MB. */
function* linesOf(file) {
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1 << 20);
    let rest = [];
    for (let n; (n = readSync(fd, chunk)) > 0; ) {
      let from = 0;
      for (let at; (at = chunk.indexOf(10, from)) !== -1 && at < n; from = at + 1) {
        yield Buffer.concat([...rest, chunk.subarray(from, at)]).toString('utf8');
        rest = [];
      }
      if (from < n) rest.push(Buffer.from(chunk.subarray(from, n)));
    }
    if (rest.length) yield Buffer.concat(rest).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

// The tool inputs that say where a call worked, with `command` and `prompt`. Not file contents, which can name anything.
const FILES = ['file_path', 'path', 'notebook_path'];

/** A transcript's API calls, one per message id, and the skills it ran. */
function parse(lines) {
  const calls = new Map();
  const skills = new Set();
  for (const line of lines) {
    if (line.includes('Skill') || line.includes('command-name')) for (const m of line.matchAll(SKILL_USE)) skills.add(m[1] ?? m[2]);
    if (!line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const id = o.message?.id ?? o.requestId;
    if (o.type !== 'assistant' || !o.message?.usage) continue;
    let c = calls.get(id);
    if (!c) calls.set(id, (c = { id, usage: o.message.usage, model: o.message.model, branch: o.gitBranch ?? '', cwd: o.cwd, at: o.timestamp, files: [], command: '', prompt: '' }));
    for (const block of Array.isArray(o.message.content) ? o.message.content : []) {
      if (block?.type !== 'tool_use') continue;
      const text = (k) => (typeof block.input?.[k] === 'string' ? block.input[k] : '');
      c.files.push(...FILES.map(text).filter(Boolean));
      for (const k of ['command', 'prompt']) if (text(k)) c[k] += `${text(k)}\n`;
    }
  }
  return { calls: [...calls.values()], skills };
}

/**
 * Totals for some calls, plus the same totals per git branch (`byBranch`): a long session
 * that visits a PR's branch is charged to it only for the calls it made there. `ctx` is the
 * context size at the latest call.
 */
function total({ calls, skills }) {
  const s = { ...zero(), ctx: 0, byBranch: new Map(), branches: new Set(), models: new Set(), skills, first: null, last: null };
  for (const { usage: u, model, branch, at } of calls) {
    const write = u.cache_creation_input_tokens ?? 0;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const ctx = (u.input_tokens ?? 0) + write + (u.cache_read_input_tokens ?? 0);
    if (!s.byBranch.has(branch)) s.byBranch.set(branch, zero());
    for (const t of [s, s.byBranch.get(branch)]) {
      t.calls++;
      t.input += u.input_tokens ?? 0;
      t.write1h += w1h;
      t.write5m += write - w1h;
      t.read += u.cache_read_input_tokens ?? 0;
      t.readEq += (u.cache_read_input_tokens ?? 0) * readWeight(model);
      t.output += u.output_tokens ?? 0;
      t.peak = Math.max(t.peak, ctx);
    }
    s.ctx = ctx;
    if (branch) s.branches.add(branch);
    if (model) s.models.add(model);
    s.first ??= at;
    s.last = at ?? s.last;
  }
  return s;
}

/** Totals for one transcript's text, whatever repo it worked on. */
export const summarize = (text) => total(parse(text.split('\n')));

export const inputEquivalent = (s) =>
  Math.round(s.input * WEIGHTS.input + s.write5m * WEIGHTS.write5m + s.write1h * WEIGHTS.write1h + s.output * WEIGHTS.output + s.readEq);

const ROLES = [
  ['builder', /\b(builder|build(?:s|ing)?|fix(?:es|ing)?|implement)/i],
  ['interrogate', /\binterrogat/i],
  ['reviewer', /\b(reviewer|review(?:s|ing)?|verdict|test plan)\b/i],
  ['audit', /\baudit/i],
  ['design', /\bdesign\b/i],
  ['orchestrator', /\borchestrat/i],
];
/** A description that starts "<role> #<n>" is that role, whatever words follow ("reviewer #12: re-review the fix"). */
const LEADING = new RegExp(`^\\s*(${ROLES.map(([name]) => name).join('|')})\\s+#\\d+`, 'i');
const roleOf = (description) => LEADING.exec(description)?.[1].toLowerCase() ?? ROLES.find(([, re]) => re.test(description))?.[0] ?? null;

/** A top-level session with no issue, by the skills it ran: a designer's, or the orchestrator's. */
function roleBySkills(skills) {
  if (skills.some((k) => k === 'melon-concept' || k === 'grilling')) return 'design';
  if (skills.includes('melon-mode')) return 'orchestrator';
  return null;
}

/**
 * Which issues and role a transcript belongs to. Subagents are named by the orchestrator
 * ("builder #127"); a top-level session counts as the builder of the issue its branch starts
 * with ("127-bond-wording").
 */
export function attribute({ description = '', branches = [], skills = [] }) {
  const issues = new Set([...description.matchAll(/(?:#|\bissue\s+)(\d+)/gi)].map((m) => Number(m[1])));
  let role = roleOf(description);
  if (issues.size === 0) {
    for (const b of branches) {
      const n = /^(\d+)-/.exec(b)?.[1];
      if (n) issues.add(Number(n));
    }
    if (issues.size && !role) role = 'builder';
    role ??= roleBySkills(skills);
  }
  return { issues: [...issues], role: role ?? (description ? 'other' : 'session') };
}

/**
 * Where each call worked: { ours, branch }, or null when nothing in the transcript says. A call belongs
 * to one repo: the first it works in (a file it opens, a folder it goes to), else the first it
 * mentions, else its session's folder, else where the session worked last. An agent's folder can stay
 * a parent workspace for its whole run while every command goes to a worktree. A mention doesn't move
 * the calls after it; it speaks for them only when nothing else in the transcript does.
 */
function placeCalls(calls, dir, find) {
  const seen = calls.map((c) => {
    const { at, names } = find.call(c);
    return { at, names, moves: at ?? (c.cwd ? find.folder(c.cwd, c.branch) : find.projectDir(dir, c.branch)) };
  });
  let here = seen.find((s) => s.moves)?.moves ?? seen.find((s) => s.names)?.names ?? null;
  return seen.map((s) => {
    here = s.moves ?? here;
    return s.at ?? s.names ?? here;
  });
}

/**
 * Every transcript that worked on the repo at `repoRoot` or one of its worktrees, wherever its
 * session was started, with only the calls it made there. An agent named for an issue ("builder
 * #12") worked on one repo: it counts whole where most of its calls are (an even split: where it
 * started), and not at all elsewhere. Only sessions run on this machine leave transcripts here; cloud
 * sessions keep theirs where they ran.
 * `unplaced`: transcripts left out though they may be this repo's (nothing says where they worked, or
 * a named agent with fewer calls here, `here` of them). `unread`: files that couldn't be read.
 */
export function collectAll(repoRoot, projectsDir = PROJECTS) {
  const out = [];
  const unplaced = [];
  const unread = [];
  if (!existsSync(projectsDir)) return { transcripts: out, unplaced, unread };
  const files = [];
  const stat = (path) => {
    const s = statSync(path, { throwIfNoEntry: false });
    if (!s) unread.push(path);
    return s;
  };
  const add = (path, metaFile) => {
    const s = stat(join(projectsDir, path));
    if (s) files.push({ path, metaFile, born: s.birthtimeMs });
  };
  const describe = (metaFile) => {
    if (!metaFile || !existsSync(metaFile)) return '';
    try {
      return JSON.parse(readFileSync(metaFile, 'utf8')).description ?? '';
    } catch {
      unread.push(metaFile);
      return '';
    }
  };
  for (const dir of readdirSync(projectsDir)) {
    const base = join(projectsDir, dir);
    if (!stat(base)?.isDirectory()) continue;
    for (const entry of readdirSync(base)) {
      if (entry.endsWith('.jsonl')) add(join(dir, entry));
      const subDir = join(base, entry, 'subagents');
      if (!existsSync(subDir)) continue;
      for (const f of readdirSync(subDir).filter((x) => x.endsWith('.jsonl'))) {
        add(join(dir, entry, 'subagents', f), join(subDir, f.replace(/\.jsonl$/, '.meta.json')));
      }
    }
  }
  // A resumed or forked session's file starts with a copy of the one it came from, ids included.
  // The original keeps those calls: sessions before their subagents, and the oldest file first.
  files.sort((a, b) => Boolean(a.metaFile) - Boolean(b.metaFile) || a.born - b.born);
  const find = repoFinder(repoRoot, encodeProjectDir);
  const counted = new Set();
  for (const { path, metaFile } of files) {
    const { calls, skills } = parse(linesOf(join(projectsDir, path)));
    const fresh = calls.filter((c) => !counted.has(c.id));
    fresh.forEach((c) => counted.add(c.id));
    if (!fresh.length) continue;
    const at = placeCalls(fresh, path.split(sep)[0], find);
    const own = fresh.flatMap((c, i) => (at[i]?.ours ? [{ ...c, branch: at[i].branch }] : []));
    if (!own.length && at.some(Boolean)) continue; // another repo's
    const description = describe(metaFile);
    const s = total({ calls: own, skills });
    const who = metaFile ? attribute({ description }) : attribute({ branches: [...s.branches], skills: [...skills] });
    const whole = () => ({ file: path, description, ...total({ calls: fresh, skills }), ...who });
    const isNamed = description && who.issues.length;
    const mostly = own.length * 2 > fresh.length || (own.length * 2 === fresh.length && at[0]?.ours);
    if (!own.length || (isNamed && !mostly)) unplaced.push({ ...whole(), here: own.length });
    else out.push(isNamed ? whole() : { file: path, description, ...s, ...who });
  }
  return { transcripts: out, unplaced, unread };
}

/** The transcripts alone, for callers that don't report what was left out. */
export const collect = (repoRoot, projectsDir) => collectAll(repoRoot, projectsDir).transcripts;

const branchIssue = (b) => {
  const n = /^(\d+)-/.exec(b ?? '')?.[1];
  return n ? Number(n) : null;
};

/** The part of a transcript whose calls ran on a branch `keep` accepts. */
function slice(t, keep) {
  const s = { ...t, ...zero() };
  for (const [b, c] of t.byBranch) {
    if (!keep(b)) continue;
    for (const k of COUNTS) s[k] += c[k];
    s.peak = Math.max(s.peak, c.peak);
  }
  return s;
}

/** A subagent named for an issue ("builder #12") belongs to that issue whole, whatever branch it sat on. */
const named = (t) => Boolean(t.description) && t.issues.length > 0;

/**
 * What belongs to a PR: every agent named for one of its issues, whole; from any other
 * transcript, only the calls made on the PR's branch or a branch named for one of its issues.
 */
export function forPr(transcripts, { issues, branch }) {
  const set = new Set(issues);
  const out = [];
  for (const t of transcripts) {
    if (named(t)) {
      if (t.issues.some((i) => set.has(i))) out.push(t);
    } else if (!t.byBranch) {
      if (t.issues.some((i) => set.has(i)) || (branch && t.branches.has(branch))) out.push(t);
    } else {
      const s = slice(t, (b) => (branch && b === branch) || set.has(branchIssue(b)));
      if (s.calls) out.push(s);
    }
  }
  return out;
}

export const totalInputEq = (list) => list.reduce((n, t) => n + inputEquivalent(t), 0);

/**
 * Cost over a period, by when each transcript started: attributed to work items, and overhead
 * (the orchestrator's own sessions, design and owner chats: anything with no issue).
 */
export function period(transcripts, { since, until = '9999-99-99' }) {
  const inWindow = transcripts.filter((t) => {
    const d = (t.first ?? '').slice(0, 10);
    return d >= since && d <= until;
  });
  const attributed = [];
  const overhead = [];
  for (const t of inWindow) {
    if (named(t) || !t.byBranch) {
      (t.issues.length ? attributed : overhead).push(t);
      continue;
    }
    // A session's calls on issue branches are work; the rest (on main, say) is overhead.
    const work = slice(t, (b) => branchIssue(b) !== null);
    const rest = slice(t, (b) => branchIssue(b) === null);
    if (work.calls) attributed.push(work);
    if (rest.calls) overhead.push({ ...rest, role: t.description ? t.role : (roleBySkills([...(t.skills ?? [])]) ?? 'session') });
  }
  return { attributed, overhead };
}

/**
 * Blocking findings in a review verdict: the count the marker states ("CHANGES @ <sha> (2 blocking)"),
 * else the top-level list items under a "Blocking" heading, however it's formatted (bold, a
 * markdown heading, a blank line before the list, numbered items).
 */
export function countBlocking(body) {
  const text = body ?? '';
  const stated = /^REVIEW VERDICT:\s*CHANGES\b[^\n]*\((\d+)\s+blocking\)/im.exec(text);
  if (stated) return Number(stated[1]);
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?Blocking\b/i.test(l));
  if (start === -1) return 0;
  let n = 0;
  for (const l of lines.slice(start + 1)) {
    if (!l.trim()) continue;
    const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(\S.*)$/.exec(l);
    if (!item) {
      if (/^\s+\S/.test(l)) continue; // a wrapped line of the item above
      break; // the next section
    }
    if (item[1].length || /^none\b/i.test(item[2])) continue; // nested detail, or "none"
    n++;
  }
  return n;
}

export const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
