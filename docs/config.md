# melon.config.json

Lives at the target repo's root. Every field is optional except where a command needs it. Defaults are in `cli/lib/config.mjs`; a full example is `examples/monorepo.config.json`. Globs support `**`, `*`, `?` and `{a,b}`.

| Field | Default | Used by | Meaning |
|---|---|---|---|
| `mainBranch` | `main` | all | the trunk |
| `timeZone` | `UTC` | merge | the daily-log day (IANA zone) |
| `signature` | `[orchestrator]` | merge, batch | last line of comments the CLI posts for the orchestrator |
| `checks[]` | `[]` | check | `{ name, run, paths?, docsOnly?, needs? }`, in run order. Without `paths`, it always runs; with `paths`, only when a changed file matches. `docsOnly: true` means it also runs when every change is docs-only. `needs` is a shell probe (`"docker info"`): when it fails, the check is reported **not run**, never passed, and an S PR recorded that way gets CI at merge. |
| `docsOnly` | `["docs/**", "**/*.md"]` | check | when every changed path matches, only `docsOnly` checks run |
| `checks[].name` | none | check | may not contain `,` `;` `(` `)` or a line break (`\n`, `\r`, U+2028, U+2029): they would break the `MELON CHECK` record the gate parses. `melon check` exits 2 naming the check before doing anything else, whichever checks are selected |
| `check.recordExcerpt` | `false` | check | `true` (only a literal `true`): a FAIL record posted by `--record` also carries an indented excerpt of each failing check's output, bounded to 4000 characters. Otherwise it names the failing checks only, since output can carry secrets or private data; the console and `.melon/logs/` still have it |
| `checks[].affected` | none | check | under `melon check --affected` (the pre-push run for M/H, whose evidence is CI), the command this check runs instead of `run`, with `{packages}` replaced by the changed packages under its `paths`: repo-relative directories, space-separated, each shell-quoted when needed (`"vitest run {packages}"` → `vitest run packages/a packages/b`). A file's package is the nearest directory above it with a `package.json`, limited to the root's workspaces when it declares them (`package.json` `workspaces`, or `pnpm-workspace.yaml`). A changed file at the root or in no package runs this check's full `run`. Without `--affected`, ignored. `--affected` is never recorded: `--affected --record` exits 2, since S evidence stays the path-selected run |
| `checks[].failOnSkip` | `false` | check | `true`: the check fails when a test in it skipped itself (no database, say), or when no Vitest, Jest or `node --test` summary is found in its output. Otherwise skipped tests are only shown |
| `checks[].ciOnly` | `false` | check | `true`: under `melon check --affected`, this check (a database or e2e suite) doesn't run and is printed **left to CI**, never passed; the result line lists it (`left to CI: <checks>`). `--only` naming it runs it. Without `--affected`, ignored |
| `tiers.h` | `[]` | gate, focus | systemic paths: touching one requires H |
| `tiers.hEdits` | `[]` | gate, focus | files that require H only when a line is deleted or changed (appending doesn't) |
| `tiers.m` | `[]` | gate | paths that require at least M |
| `tiers.sMaxChurn` | `400` | gate | more changed lines of code than this requires at least M |
| `tiers.churnIgnore` | docs, `*.md`, fixtures, snapshots, lockfiles | gate, focus | paths that don't count toward churn |
| `tiers.nonLogic` | tests (`**/test/**`, `**/tests/**`, `**/__tests__/**`, `*.test.*`, `*.spec.*`), docs (`docs/**`, `*.md`), config (`*.json`, `*.yml`, `*.yaml`, `*.toml`) | gate, focus, launch, status | files that aren't logic: on a glob `h`/`m` path, or holding a hotspot, they don't raise the tier (an exact `h`/`m` path keeps its floor for any file; `hEdits` and churn still count). A repo's list replaces the default. `melon launch` reads it for the Owned-paths floor and the eligible tier |
| `hotspots[]` | `[]` | gate, status | `{ name, paths, appendOnly? }`. A PR holds a hotspot when it modifies, removes or renames a matching file. New files never count, and neither do `appendOnly` files whose diff deletes no line. |
| `migrations.paths` | `[]` | gate, status | adding a file here takes the single migration slot |
| `pr.requiredSections` | Plan, State, Data, Impact, Decisions, Unconfirmed facts | gate | each must appear as a heading (`## X`) or bold label (`**X:**`) |
| `pr.requiredSectionsByTier` | `{ "s": ["Plan", "State", "Impact"] }` | gate | per-tier override of `pr.requiredSections`; S skips Data, Decisions and Unconfirmed facts |
| `gate.ownerReviewBlocks` | `false` | gate | `true`: an `owner-review` label holds the merge until the owner removes it (for repos where rule changes must wait for the owner) |
| `pr.impactLabel` | `Idea` | merge | the bold label whose first sentence becomes the daily-log line |
| `pr.changeQuestions` | S: `Idea`, `System`; M and H: `Idea`, `System`, `Patterns`, `Long term` | gate, status | bold labels each tier must answer in the PR (a placeholder comment counts as blank); `melon status` prints each open PR's `System` line |
| `todo.pattern`, `todo.ignore` | TODO without `#n`; `**/*.md` | gate | regex applied to added lines; globs to skip |
| `recordApps` | `[]` | gate, merge, ledger, waits | apps whose comments count as records, by login (`"example-app[bot]"`). List only one whose text strangers can't influence. People need no entry: they count by write access |
| `ci.workflow` | `ci.yml` | merge | the CI workflow: dispatched on main per S batch; merge waits while a run of it on a PR's head is unfinished |
| `ci.requiredFor` | `["m", "h"]` | merge | tiers that need green PR CI. An M or H tier left out needs a complete `melon check --full --record <pr>` pass on the exact head instead, or a passing run of `ci.workflow` on it. Either way the head must contain its base branch's tip, read again just before the merge; GitHub pins only the head, so a branch rule requiring up-to-date branches closes the last moment |
| `ci.batchAfterSMerges` | `3` | merge | dispatch CI on main after this many S merges |
| `records.<name>` | GitHub (below) | merge, status, labels, records | where each record lives: `{ "kind": "github-issues" }`, `{ "kind": "github-issue", "label": "…" }` or `{ "kind": "file", "path": "…" }`. Other kinds are valid config but fail when a command needs them. |
| `batch.minIssues`, `batch.labels` | `3`; `found-by-agent`, `bug` | batch | when an area is ready to batch, and which issues are candidates |
| `staleDays` | `3` | status | a non-parked PR with no update for this long shows as stale |
| `status.untieredLabels` | `[]` | status | extra labels for issues that aren't work items (record labels are always excluded) |
| `areas` | `[]` | labels | `area:*` labels to create |
| `audits.sourceGlobs`, `audits.ignoreGlobs` | `**/src/**/*.{ts,tsx}`; tests, node_modules, dist | audit | what the scanners read |
| `audits.tokenFiles` | `[]` | audit | design-token files (literals allowed there; keys checked for use) |
| `audits.componentMaxLines` | `250` | audit | react-composition size limit |
| `audits.rulesDoc` | `null` | audit | a reference doc with numbered sections (`## 3. …`); docs-drift checks `§N` references against it |
| `audits.envExample` | `.env.example` | audit | where every env var must be listed |
| `audits.allowedHosts` | `[]` | audit | known outbound hosts (data sources, providers) |
| `context.limit` | `320000` | context, the commit hook | over this many tokens of context, a builder stops at its milestone and hands back; `--limit` overrides |

## Records and their defaults
| Record | Default | Used by |
|---|---|---|
| `workItems` | `{ "kind": "github-issues" }` | status, batch |
| `decisionLog` | `{ "kind": "github-issue", "label": "decisions", "title": "Decision log" }` | records, labels |
| `ownerList` | `{ "kind": "github-issue", "label": "owner-attention", "title": "Owner attention" }` | records, labels |
| `direction` | `{ "kind": "github-issue", "label": "direction", "title": "Direction" }` | records, labels |
| `dailyLog` | `{ "kind": "github-issue", "label": "daily-log", "titlePrefix": "Daily log ", "per": "day" }` | merge |

Override only what differs, for example `"records": { "ownerList": { "label": "owner" } }`. Work items declare dependencies with a `Depends on: #n` line (also `Blocked by:` or `After:`), which `melon status` reads.

## Markers the CLI reads
A marker counts only at the very start of a comment, and only when its author has write access to the repo now (by GitHub's permission lookup, not `author_association`), or is an app in `recordApps`. Others are named in the output and don't count. When an author's access can't be read and their record could change the result, the command stops and says to try again. Reading others' access takes write access too.

| Marker (first line of a comment) | Posted by | Read by |
|---|---|---|
| `MELON CHECK: PASS @ <sha> (<mode>: <checks>[; not run: <checks>])` | `melon check --record` | gate (S tier; `not run` means merge runs CI); merge (M/H without required CI: mode `full`, nothing `not run` or `skipped`, at the exact head) |
| `MELON CHECK: PASS @ <sha> (<mode>: <checks>[; not run: <checks>][; skipped: <checks>])`, mode `only` with `--only` | `melon check --record` with `--only`/`--skip` | gate (S tier; `skipped` counts as `not run`: merge runs CI) |
| `MELON CHECK: FAIL @ <sha> (<mode>: <checks>; failed: <checks>[; not run: …][; skipped: …])`, then an indented excerpt only with `check.recordExcerpt: true` | `melon check --record` on a failure, clean tree only | gate (S tier): never accepted; a later PASS at the head replaces it |
| `…; skipped tests: <check> <n>, …)`, last in the parenthesis of a `MELON CHECK` record | `melon check --record`, when tests skipped themselves | gate (S tier) and merge (M/H without required CI): shown, never a refusal |
| `TEST PLAN` | reviewer, on the issue or PR | gate (M/H) |
| `PLAN AGREED` | builder | gate (H) |
| `REVIEW VERDICT: APPROVE @ <sha>` / `CHANGES @ <sha> (<n> blocking)` | reviewer, on the PR | gate (M/H); the latest counts. ledger reads the blocking count |
| `RUNNING <job> #n` | an agent's last line while its own long job runs | the orchestrator: not a hand-back, nothing to do |

`melon check --record` ends the `MELON CHECK` line with the machine's load after the parenthesis (`load <1-min avg> on <n> cpus`); readers ignore it.

## Lines the CLI reads in bodies
| Line | Where | Read by |
|---|---|---|
| `Closes #n` | PR body | gate, status, ledger, merge |
| `Depends on: #n` (or `Blocked by:`, `After:`) | work item | status |
| `\| D<n> \| … \| #<work item> \|` | decision-log record, a table row; the last cell names the work items | gate, merge |
| `D<n> → <where>` (or `->`) | PR body, under Decisions | gate (a file it names must exist at the head, and the line if given); merge removes `D<n>` from the decision log |
| `Caused by: #<pr>` (or `Regressed in`, `Introduced in`) | a bug issue | merge (tags the fix in the daily log), escapes |
| `#n` in the order section (the heading that says "order"; the whole body if there's none), outside comments | direction record | status: ready work is listed by first mention; unmentioned ready work is listed apart. `melon direction place` adds `<k>. #n: <why>` there |
| `<!-- melon:next-decision D<n> -->` | decision-log record | `melon decision add` (the next id; written by it, so ids don't repeat after graduation) |
| `**Owned paths:** `a`, `b/**`` | work item (the brief) | status: warns when the paths fall under a higher tier (`tiers.h`/`tiers.m`) than the item's label. Paths are the backticked items, or comma-separated; a glob counts when it or its literal part matches a tier glob, or a tier glob's literal part matches it |

`melon waits` times merged PRs from the `TEST PLAN`, `PLAN AGREED` (which the orchestrator may also post), `REVIEW VERDICT` and `MELON CHECK` comments, the `needs-owner` label, and the runs of `ci.workflow`.

A recorded SHA covers the PR head when the head is that commit, or when the PR's only commits since are merges; commits that arrive from `main` by merging it in don't count, so merging `main` doesn't cost a new review.

## Local state
- `.melon/logs/<check>.log`: full output of the last `melon check` run (gitignored).
- `~/.melon/check.lock`: the machine-wide `melon check` lock (`{ pid, repo, started, boot }`), one per user, shared by every repo; a second check waits for it. A lock is taken over when its pid is gone, when it's from before the machine restarted (Linux and macOS, by the system's boot id), or when the file names no holder. One waiter at a time does that, under `check.lock.takeover`; if a process is killed while holding that file, later checks name it and wait until it's deleted. The home folder is the one in the user's account, whatever `HOME` and `TMPDIR` say. If it can't be written, the check says so and runs without the lock. `--no-lock` skips it. `MELON_LOCK_DIR` puts it in another folder (for tests: sessions that share a machine must share the lock). Versions up to 0.11.0 kept it in the temp folder and don't wait for this one, nor it for them.
- `<git common dir>/melon-state.json`: the S-merge counter, shared by every worktree of the repo.

## The vendored copy's manifest
`melon init` writes `melon-manifest.json` beside `VERSION` in the copy (`tools/melon`, or `--to`): `{ version, files: { <path in the copy>: <git blob id> } }`, for the files that run copied; re-running it rewrites the manifest. `melon gate` finds a copy by this file at the PR head, and doesn't count churn in the copy's changed files whose blob there is the one listed (nor in the manifest itself), and says how many lines that was. Every other changed file in the copy (edited, or not in the manifest) counts in full. The copy's paths still count for `tiers.h`, `tiers.hEdits` and `tiers.m`. A copy without a manifest counts as before.
