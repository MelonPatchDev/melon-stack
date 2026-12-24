// The comments that count as records (verdicts, plans, checks, daily-log lines). Anyone can comment
// on a public repo, so a marker counts only at the start of a comment, from an account with write
// access. Every command reads comments through here.
import { ghApiList, ghJson } from './sh.mjs';

/** What starts a record, or the reviewer's signature that ends any other comment of theirs. */
const MARKER = /^(TEST PLAN|PLAN AGREED|PLAN DIFFERS|REVIEW VERDICT|MELON CHECK)\b|\[reviewer #\d+\]\s*$/;

const LOOKUP_MS = 10_000;
const COUNTS = {};
const access = new Map(); // login → { why it doesn't count, unread: that couldn't be read }; read once per run

/**
 * GitHub's own answer to "what may this account do here". Not `author_association`: a MEMBER or
 * COLLABORATOR may have read access only. `permission` folds roles into admin, write, read, none.
 */
function lookUp(login) {
  try {
    const { permission } = ghJson(['api', `repos/{owner}/{repo}/collaborators/${encodeURIComponent(login)}/permission`], { timeout: LOOKUP_MS });
    return ['admin', 'write'].includes(permission) ? COUNTS : { why: 'no write access' };
  } catch (err) {
    if (/ is not a user\b/.test(err.message)) return { why: 'the account is gone' };
    return { why: `UNCHECKED, couldn't read their access (${err.message.split('\n')[0]})`, unread: true };
  }
}

function standing(user, config) {
  if (!user?.login) return { why: 'the account is gone' };
  // GitHub reports no permission for apps, so a repo names the ones that post its records.
  if (user.type === 'Bot') return [config.recordApps].flat().includes(user.login) ? COUNTS : { why: 'an app not in recordApps' };
  if (!access.has(user.login)) access.set(user.login, lookUp(user.login));
  return access.get(user.login);
}

/**
 * Splits comments ([{ body, user }], as REST returns them) into those with a marker from an account
 * that counts, those whose author's access couldn't be read, and a line per comment that doesn't
 * count. The line never quotes the comment: agents read it.
 */
function split(comments, config, number, marker) {
  const counted = [];
  const unread = [];
  const ignored = new Set();
  for (const c of comments) {
    const m = marker.exec(c.body ?? '');
    if (!m) continue;
    const { why, unread: unknown } = standing(c.user, config);
    if (!why) {
      counted.push(c);
      continue;
    }
    const text = `${m[1] ?? m[0].trim()} on #${number} by ${c.user?.login ?? 'unknown'}: ${why}`;
    ignored.add(text);
    if (unknown) unread.push({ c, text });
  }
  return { counted, unread, ignored: [...ignored] };
}

/**
 * The records on an issue or PR, oldest first: { records, unread, ignored: [text] }. `unread` ones may
 * or may not count: a caller whose answer they could change (`undecided`) stops instead of answering.
 */
export function getRecords(number, config, marker = MARKER) {
  const all = ghApiList(`repos/{owner}/{repo}/issues/${number}/comments?per_page=100`);
  const { counted, unread, ignored } = split(all, config, number, marker);
  const rec = (c) => ({ body: c.body, createdAt: c.created_at, order: all.indexOf(c) });
  return { records: counted.map(rec), unread: unread.map(({ c, text }) => ({ ...rec(c), text })), ignored };
}

/**
 * The unread records that would change `answer(records)` if they counted. One at a time is enough:
 * the newest record decides, or any one does.
 */
export function undecided(answer, records, unread) {
  const now = answer(records);
  return unread.filter((u) => answer([...records, u].sort((a, b) => a.order - b.order)) !== now);
}

/** Which records couldn't be judged, and what to do. */
export const undecidedText = (unread) => `${ignoredText([...new Set(unread.map((u) => u.text))])}. It could change the result: try again`;

/** Every event on an issue or PR (commits, labels, and of the comments only the records), oldest first. */
export function getTimeline(number, config) {
  const all = ghApiList(`repos/{owner}/{repo}/issues/${number}/timeline?per_page=100`);
  const { counted, ignored } = split(all.filter((e) => e.event === 'commented'), config, number, MARKER);
  const keep = new Set(counted);
  return { timeline: all.filter((e) => e.event !== 'commented' || keep.has(e)), ignored };
}

/** The ignored records on one line, the first few in full. */
export const ignoredText = (ignored, max = 5) =>
  `${ignored.slice(0, max).join('; ')}${ignored.length > max ? `; … ${ignored.length - max} more` : ''}`;

/** Names ignored records on stderr, for commands whose stdout is the result. */
export function sayIgnored(ignored) {
  if (ignored.length) console.error(`! records not counted — ${ignoredText(ignored)}`);
}
