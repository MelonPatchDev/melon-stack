// The comments that count as records (verdicts, plans, checks, daily-log lines). Anyone can comment
// on a public repo, so a marker counts only from an account with write access. Every command reads
// comments through here.
import { ghApiList, ghJson } from './sh.mjs';

const MARKER = /^(TEST PLAN|PLAN AGREED|PLAN DIFFERS|REVIEW VERDICT|MELON CHECK)\b|\[reviewer #\d+\]/m;

const access = new Map(); // login → why it doesn't count, or null; read once per run

/**
 * GitHub's own answer to "what may this account do here". Not `author_association`: a MEMBER or
 * COLLABORATOR may have read access only. `permission` folds roles into admin, write, read, none.
 */
function lookUp(login) {
  try {
    const { permission } = ghJson(['api', `repos/{owner}/{repo}/collaborators/${encodeURIComponent(login)}/permission`]);
    return ['admin', 'write'].includes(permission) ? null : 'no write access';
  } catch (err) {
    return `UNCHECKED, couldn't read their access (${err.message.split('\n')[0]})`;
  }
}

function whyNot(user, config) {
  if (!user?.login) return 'the account is gone';
  // GitHub reports no permission for apps, so a repo names the ones that post its records.
  if (user.type === 'Bot') return config.recordApps.includes(user.login) ? null : 'an app not in recordApps';
  if (!access.has(user.login)) access.set(user.login, lookUp(user.login));
  return access.get(user.login);
}

/**
 * Splits comments ([{ body, user }], as REST returns them) into those with a marker from an account
 * that counts, and a line per ignored one. The line never quotes the comment: agents read it.
 */
function split(comments, config, number, marker) {
  const counted = [];
  const ignored = new Set();
  for (const c of comments) {
    const m = marker.exec(c.body ?? '');
    if (!m) continue;
    const why = whyNot(c.user, config);
    if (why) ignored.add(`${m[1] ?? m[0].trim()} on #${number} by ${c.user?.login ?? 'unknown'}: ${why}`);
    else counted.push(c);
  }
  return { counted, ignored: [...ignored] };
}

/** The records on an issue or PR, oldest first: { records: [{ body, createdAt }], ignored: [text] }. */
export function getRecords(number, config, marker = MARKER) {
  const { counted, ignored } = split(ghApiList(`repos/{owner}/{repo}/issues/${number}/comments?per_page=100`), config, number, marker);
  return { records: counted.map((c) => ({ body: c.body, createdAt: c.created_at })), ignored };
}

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
