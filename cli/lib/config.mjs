import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const CONFIG_FILE = 'melon.config.json';

export const DEFAULTS = {
  mainBranch: 'main',
  timeZone: 'UTC',
  signature: '[orchestrator]',
  checks: [],
  // recordExcerpt: post failing output on the PR with a FAIL record. Off: output can carry secrets.
  check: { recordExcerpt: false },
  docsOnly: ['docs/**', '**/*.md'],
  tiers: {
    h: [],
    hEdits: [],
    m: [],
    sMaxChurn: 400,
    churnIgnore: ['docs/**', '**/*.md', '**/fixtures/**', '**/__fixtures__/**', '**/*.snap', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'],
    // nonLogic: tests, docs and config. On a glob h/m floor or in a hotspot they don't raise the tier.
    nonLogic: [
      '**/test/**', '**/tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*',
      'docs/**', '**/*.md',
      '**/*.json', '**/*.yml', '**/*.yaml', '**/*.toml',
    ],
  },
  hotspots: [],
  migrations: { paths: [] },
  pr: {
    requiredSections: ['Plan', 'State', 'Data', 'Impact', 'Decisions', 'Unconfirmed facts'],
    // S needs less: no reviewer reads Data or Unconfirmed facts, and S rarely settles a decision.
    requiredSectionsByTier: { s: ['Plan', 'State', 'Impact'] },
    impactLabel: 'Idea',
    // The change questions each tier must answer in the PR's Impact section.
    changeQuestions: { s: ['Idea', 'System'], m: ['Idea', 'System', 'Patterns', 'Long term'], h: ['Idea', 'System', 'Patterns', 'Long term'] },
  },
  // ownerReviewBlocks: an `owner-review` label holds the merge until the owner removes it.
  gate: { ownerReviewBlocks: false },
  // recordApps: apps whose comments count as records (people count by their write access).
  recordApps: [],
  todo: { pattern: '\\bTODO\\b(?!\\s*[(:]?\\s*#\\d+)', ignore: ['**/*.md'] },
  ci: { workflow: 'ci.yml', requiredFor: ['m', 'h'], batchAfterSMerges: 3 },
  batch: { minIssues: 3, labels: ['found-by-agent', 'bug'] },
  staleDays: 3,
  // context.limit: over this many tokens of context, a builder hands back at its milestone.
  context: { limit: 320_000 },
  status: { untieredLabels: [] },
  records: {},
  areas: [],
  audits: {
    sourceGlobs: ['**/src/**/*.{ts,tsx}'],
    ignoreGlobs: ['**/*.test.{ts,tsx}', '**/test/**', '**/node_modules/**', '**/dist/**'],
    tokenFiles: [],
    componentMaxLines: 250,
    rulesDoc: null,
    envExample: '.env.example',
    allowedHosts: [],
  },
};

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = k in base ? merge(base[k], v) : v;
  return out;
}

/** Walk up from `start` to the nearest melon.config.json; the repo root is its directory. */
export function findConfig(start = process.cwd()) {
  let dir = resolve(start);
  for (;;) {
    const file = join(dir, CONFIG_FILE);
    if (existsSync(file)) return file;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function loadConfig(start) {
  const file = findConfig(start);
  if (!file) {
    throw new Error(`No ${CONFIG_FILE} found from ${start ?? process.cwd()} upward. Run \`melon init\`.`);
  }
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file}: melon.config.json must be a JSON object`);
  return { ...merge(DEFAULTS, raw), root: dirname(file), file };
}
