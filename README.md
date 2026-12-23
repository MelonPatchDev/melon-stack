# melon-stack

**Autonomous Claude Code development for people who can't afford to waste tokens.**

Agent teams are powerful, but every agent, every review round and every re-read of a long session costs tokens, and on a hobby budget or a usage-limited subscription those run out. Rigorous agent engineering is easy when agent time is cheap. melon-stack asks a different question: **what's the most useful work an agent team can do per token?**

The answer it settles on:
- **Spend judgment early.** Design questions get settled with you, or by an orchestrator that writes down and flags its decisions, before any builder starts. That's the cheapest place to spend.
- **Scale process to risk.** A docs fix doesn't get the same review as a migration. Small changes merge on scripted checks with no reviewer; most PRs get one review pass; only changes that could break something systemic get the deep one.
- **Turn judgment into tests.** The reviewer writes the test plan *before* the code exists, and the builder writes those tests first. Review then checks a plan instead of re-deriving the code.
- **Script the mechanics.** Labels, hotspots, migration slots, CI and the daily log are handled by a small CLI, not by agents reasoning about process.
- **Measure what it costs, and what it lets through.** A ledger reads Claude Code's own session transcripts, so you know what each PR really cost, not what agents estimate. An escape count tracks how often each tier's PRs later needed a fix, so you can tell whether cheaper review is really safe.
- **The code is the documentation.** Plans, specs and decisions live in your tracker and look forward only. When work merges, each decision graduates into a test, type or rule, and leaves the log. The repo holds only docs that describe what's true now.

It's a Claude Code plugin: skills, playbooks, two agent definitions, templates, and `melon`, a zero-dependency Node CLI.

## Install

```bash
/plugin marketplace add MelonPatchDev/melon-stack
/plugin install melon-stack@melon-stack
```

Claude Code prefixes plugin skills, so `melon-mode` is `/melon-stack:melon-mode`.

## Get started

1. **Adopt it in a repo:** run `/melon-stack:melon-setup` in the repo. It vendors the CLI into `tools/melon/`, writes `melon.config.json`, sets up the records (direction, decision log, owner list) and labels, and writes one short doc agents rely on: `docs/agent-map.md`.
2. **Design something:** `/melon-stack:melon-concept let's design <idea>`. You get grilled one question at a time, then you get a spec and a set of issues, each with a brief, a tier and its dependencies.
3. **Run it:** `/melon-stack:melon-mode orchestrate`. The orchestrator launches up to three builders (each M/H builder paired with a reviewer), gates each PR and merges it.

Requirements: Node 22+, `git`, and the GitHub CLI (`gh`) signed in.

Limits: one repo per orchestrator (across several repos, an orchestrator runs while its project is active and stops when it's done or idle, and reports only when something changes state; see [orchestrate §9](skills/melon-mode/playbooks/orchestrate.md)), GitHub for the records, markers and CI dispatch (another tracker fails with a clear message), and Claude Code transcripts on the machine that runs `melon ledger`.

## How work flows

```
idea ──melon-concept──▶ spec + sliced issues (briefs, tiers, dependencies)
     ──orchestrator──▶ builder (+ reviewer for M/H) per issue, up to 3 in parallel
     ──test plan────▶ reviewer posts TEST PLAN blind; H: builder agrees before code
     ──build────────▶ design settled, milestones, diff self-review, melon check (--affected for M/H)
     ──gate─────────▶ melon gate + verdict (M/H) + CI once (M/H)
     ──merge────────▶ melon merge: squash, daily log with the measured ledger
```

### Tiers
| Tier | When | What it gets |
|---|---|---|
| `tier:s` | the default when eligible: no logic change on a risky path or shared hotspot (tests, docs and config don't count), ≤400 changed lines of code | a scripted gate and recorded local checks. **No reviewer agent, no PR CI**; CI runs on `main` after a batch. |
| `tier:m` | a logic change on a risky path or shared hotspot, a bigger change, or a risk the paths don't show (named on the brief's Tier line) | a reviewer writes the test plan before seeing code (the builder doesn't wait for it), one review pass, at most one fix round, then CI once: the builder runs only the affected tests locally, and the CI run is the evidence |
| `tier:h` | **only** where a break would be systemic: formula code, the stored format, auth | as M, but the test plan is agreed before code and up to two fix rounds, plus a design check against the code before building, an in-depth read of the risky files (`melon focus`), and hand-computed golden tests |

The orchestrator sets the tier. The CLI only ever raises it, from the paths and size of the change.

### What it costs
The project melon-stack grew out of spent about 87M raw tokens per merged PR before these rules, and 40–45M after it added a session cap ([design.md](docs/design.md#the-cost-model)); most of that was agents re-reading their own history, which is what tiers, briefs and scripts cut. The first session after adopting 0.6.0 ([field report](https://github.com/MelonPatchDev/melon-stack/issues/1)) merged 5 PRs in about 2 hours:
- an H PR (a migration plus a query rewrite, ~4k lines) built almost from scratch cost about **30M raw**: roughly 1.5× cheaper than the capped baseline and 3× cheaper than the original;
- the orchestrator's own overhead was about **1%** of the day's tokens;
- 1 fix round in 5 PRs, 1 red CI run, no reverts. Escape rates aren't known yet.

That's one session with a different model mix, and 0.6.0's ledger over-charged sessions that only visited a PR's branch, so treat the numbers as upper bounds. melon-stack's own instructions are about 4–6k tokens per role. To get your numbers, run `melon ledger --since <date>` before and after adopting, `melon escapes` to check that cheaper review isn't letting defects through, and `melon waits` to see where PRs sat.

melon-stack's playbooks carry process only. Your product's rules (how numbers render, how data is handled) go in your `CLAUDE.md`; [examples/ground-rules.md](examples/ground-rules.md) shows the kind.

## Skills

<details>
<summary>All skills</summary>

| Skill | Use it when |
|---|---|
| [`melon-mode`](skills/melon-mode/SKILL.md) | the entry point for orchestrating, building, reviewing, picking up or pausing work. Holds the reasoning order and principles. |
| [`melon-concept`](skills/melon-concept/SKILL.md) | an idea needs to become a spec and buildable issues, with you in the loop or autonomously |
| [`grilling`](skills/grilling/SKILL.md) | you want a plan stress-tested, one question at a time |
| [`melon-audit`](skills/melon-audit/SKILL.md) | a whole-repo audit, where a script picks the files and one model pass judges them |
| [`melon-correct`](skills/melon-correct/SKILL.md) | agents keep making the same mistake; turn it into a lint, gate rule or test |
| [`simplify-single`](skills/simplify-single/SKILL.md) | a cleanup pass over a diff with at most one agent |
| [`interrogate`](skills/interrogate/SKILL.md) | a change or design needs adversaries, and only findings proven by a run count. Expensive: on request, or when an H fact stays unproven |
| [`melon-verify`](skills/melon-verify/SKILL.md) | the repo needs a scripted way to launch and drive the real app (generates a `verify-<app>` skill and feature map), or that skill needs a maintain pass |
| [`why`](skills/why/SKILL.md) | you want the reasoning behind code or a test, from the PRs and issues that argued it |
| [`teach`](skills/teach/SKILL.md) | you want a subsystem or change explained until it clicks |
| [`sharpen`](skills/sharpen/SKILL.md) | a task should be deeper, not bigger, before anyone starts it |
| [`reflect`](skills/reflect/SKILL.md) | a session taught something; route each lesson to a skill, `CLAUDE.md`, or a check |
| [`automate-me`](skills/automate-me/SKILL.md) | you want your working style captured as a personal `-mode` skill |
| [`melon-setup`](skills/melon-setup/SKILL.md) | adopting melon-stack in a repo |

</details>

<details>
<summary>The melon-mode playbooks</summary>

| Playbook | For |
|---|---|
| [orchestrate](skills/melon-mode/playbooks/orchestrate.md) | choosing work, briefs, launching agents, merging, hand-offs |
| [build](skills/melon-mode/playbooks/build.md) | the shared builder steps: settle the design, checkpoints, milestones, hand-back |
| [bug-fix](skills/melon-mode/playbooks/bug-fix.md) | reproduce as a failing test, fix the root cause, fix every occurrence |
| [feature](skills/melon-mode/playbooks/feature.md) | data shape first, one whole user-visible slice |
| [refactor](skills/melon-mode/playbooks/refactor.md) | pin behaviour, change structure, prove nothing moved |
| [systemic](skills/melon-mode/playbooks/systemic.md) | formula code, stored formats and auth (H tier) |
| [maintenance-batch](skills/melon-mode/playbooks/maintenance-batch.md) | several small fixes in one session |
| [perf](skills/melon-mode/playbooks/perf.md) | measure, explain the number, fix, guard |
| [review](skills/melon-mode/playbooks/review.md) | the test plan before code, the verdict after |
| [pickup-and-pause](skills/melon-mode/playbooks/pickup-and-pause.md) | stop cleanly and resume from the PR alone |

</details>

Agents: [`melon-builder`](agents/melon-builder.md) and [`melon-reviewer`](agents/melon-reviewer.md). Templates for briefs, test plans, verdicts, hand-offs, the daily digest, the records and the agent map are in [`templates/`](templates/).

Companions we recommend but don't bundle: Anthropic's [`frontend-design`](https://github.com/anthropics/claude-plugins-official) plugin for UI work, and any data-visualization skill you trust for charts.

## The CLI

`melon` is Node 22 with no dependencies. It shells out to `git` and `gh`, and `melon-setup` vendors it into your repo so every worktree and CI job runs the same version.

| Command | Does |
|---|---|
| `melon check [--full \| --affected] [--record <pr>]` | runs the checks for the changed paths; prints **only failures**, and a last line with the result; a check whose `needs` probe fails is **not run**, never passed; `--record` posts the pass, pinned to the commit, listing any check that didn't run; `--affected` is the builder's pre-push run (each check's `affected` command for the changed packages only, `ciOnly` checks left to CI), since CI is the evidence for M and H |
| `melon gate <pr> [--fix]` | the mechanical merge conditions: tier, PR sections, TODOs, hotspots, migration slot, clean merge, decisions graduated, test plan and verdict |
| `melon focus <pr> [--diff]` | the files a reviewer must read in depth, and their diff alone |
| `melon merge <pr> [--dry-run]` | gate → CI per tier (and for an S PR whose checks didn't all run), or a recorded full check for an M or H PR whose tier doesn't require CI → squash → daily-log line with the measured ledger → graduated decisions leave the log → batch CI on `main`; run again to finish a merge that stopped part-way; `--dry-run` also names the PRs that would need CI again if this one merged first |
| `melon ledger <pr>` · `--since <date>` | what the PR really cost, by role, from the session transcripts, counting a session only for its calls on the PR's branch · over a period, work vs. overhead (design and the orchestrator's own sessions, split), per merged PR |
| `melon context <issue>` · `--transcript <file>` | how full the latest agent on the issue (or that one transcript) is right now; exit 1 over `context.limit`, so a builder hands back at that milestone; `--quiet` says nothing under it |
| `melon escapes [--since <date>] [--settle <days>] [--cost]` | per tier, how many settled merged PRs later needed a fix (`Caused by: #<pr>`), with median cost beside it |
| `melon waits [<pr>] [--since <date>]` | where merged PRs waited, per tier: plan agreement, review, merge, CI (and how many runs), owner |
| `melon launch <issue> --role builder\|reviewer [--check]` | the setup block for one agent (branch, base sha, scratch, agent name and type, owned paths, what's in flight); exit 1 with the fix when the issue is parked, the tier label is below the Owned paths' floor or a needed hotspot is held, `UNCHECKED` when a read fails; `--check` is silent on pass |
| `melon status [--short]` | the live board: in flight, ready (dependencies closed) in the direction record's order, ready work not placed yet, what each item unlocks, hotspots, a count of parked issues; `--short`: open PRs, building items and the next 3 ready |
| `melon decision add --for <#n> --text "…"` | adds an open decision to the log with the next free `D<n>`; safe with several writers |
| `melon direction place <#n> --why "…" [--after <#m>]` | puts a work item in the direction record's order; safe with several writers |
| `melon records [--check]` | where each record lives in this repo (decision log, owner list, direction, …) |
| `melon batch [--create]` | groups small bugs by area into one maintenance issue |
| `melon finding "<title>" --area <a> [--body <text> \| --body-file <f>] [--caused-by <pr>]` | files what an agent found outside its lane as an issue labelled `parked` and `found-by-agent`; `melon launch` and `melon gate` refuse a parked issue until it's triaged |
| `melon audit <name>` | flags files for an audit: `state-machines`, `style-drift`, `react-composition`, `privacy`, `docs-drift` |
| `melon labels [--apply]` · `melon init` | create missing labels · vendor the CLI |

Configure it with `melon.config.json` ([reference](docs/config.md), [example](examples/monorepo.config.json)).

## Hooks

The plugin ships three [Claude Code hooks](https://code.claude.com/docs/en/hooks) in [`hooks/hooks.json`](hooks/hooks.json). Each is a thin adapter ([`hooks/melon-hook.mjs`](hooks/melon-hook.mjs)) around a `melon` command, so a host without hooks can run the same commands by hand. They print nothing when there's nothing to say, and stay silent in a folder with no `melon.config.json`.

| Event | Runs | Says something when |
|---|---|---|
| `PreToolUse` on `Agent`, for `melon-stack:melon-builder` and `melon-stack:melon-reviewer` | `melon launch <n> --role <r> --check` | the description isn't `builder #<n>` / `reviewer #<n>`, `melon launch` refuses or can't check, or there's no `melon.config.json` at or above the session's directory: the launch is blocked, with the fix |
| `PostToolUse` on a builder's `git commit` | `melon context --transcript <the builder's own transcript> --quiet` | the builder is over `context.limit` (hand back at this milestone), or its transcript can't be found or read (`context UNCHECKED`) |
| `SessionStart` on `resume` or `compact`, off an issue branch | prints [the orchestrator card](skills/melon-mode/cards/orchestrator.md), then `melon status --short` | always, in under 10,000 characters; `state UNCHECKED` when the board can't be read |

- **Claude Code v2.1.295 or later.** The launch hook sets `"onFailure": "block"` ("Block the action when a hook fails"), so a crash or a timeout (60 s) also blocks the launch: re-run it once `gh` answers. Older versions ignore the field, and a hook that fails there lets the launch through.
- Plugin hooks also fire inside subagents, whose hook input carries `agent_type` (plugin-scoped, such as `melon-stack:melon-builder`) and `agent_id` ("Common input fields"). The commit hook finds the builder's own transcript at `<session>/subagents/agent-<agent_id>.jsonl` beside the main session's `transcript_path` ("SubagentStop input").
- The commit hook's `if` is `Bash(git *)` ("How `if` patterns match Bash commands"), wide enough for `git -C <dir> commit`. The script then runs the check for any command with `commit` as a word of its own (not `commit-tree` or `--no-commit`): it doesn't parse shell, so it may check a command that isn't a commit, but it never misses one.
- Exit codes: 2 blocks a `PreToolUse` call and shows stderr to Claude after a `PostToolUse` ("Exit code 2 behavior per event"). `SessionStart` stdout is added to the context ("SessionStart").
- `MELON_HOOK_DUMP=<file>` makes each hook append its input JSON to that file, to see what your Claude Code version sends.

## Principles

Fourteen one-line principles live in [`melon-mode`](skills/melon-mode/SKILL.md#5-principles). Each names the model default it corrects: smallest change, fix root causes, prove it with a test, prefer deep modules, no seam without a second adapter, the code is the documentation, build the lever, explain the number, and so on.

melon-stack is deliberately **opinionated about what an agent can't know** (how agents coordinate, what's failed before, where your preferences differ from the model's defaults) **and silent about craft a capable model already has.** There are no spec-writing or module-design tutorials here; see [docs/design.md](docs/design.md#how-opinionated-to-be).

## Why it's built this way

[docs/design.md](docs/design.md) has the reasoning: the cost model (context × calls), what the first project measured, why the H tier is narrow, and what we adapted for a budget or skipped as too costly.

## Develop

```bash
npm test
```

This runs unit tests for the rules, audits and ledger, plus integration tests that run every command that writes to GitHub against a real git repo and a fake `gh`.

## Acknowledgements

melon-stack draws inspiration from:

- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** by [poteto](https://github.com/poteto) (Lauren Tan). The playbook-per-task router, the principles, "block only on a problem you can show", encoding lessons as checks (`/correct`), the benchmark checklist and the pause/pickup flow all come from pstack, adapted for a budget.
- **[Matt Pocock's skills](https://github.com/mattpocock/skills)**. `grilling` is adapted from his work; `melon-concept`'s design stage builds on his grill-with-docs approach; and the deep-module and seam principles come from his `codebase-design`.

Both are MIT-licensed; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
