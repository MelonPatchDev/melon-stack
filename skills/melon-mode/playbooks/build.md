# Build (shared steps for every builder)

**You own one issue from brief to merge-ready, inside its owned paths.** Use this with the task playbook (bug-fix, feature, refactor, systemic, maintenance-batch or perf); a docs or copy change needs none. The steps fix what other agents depend on; how you engineer is yours.

1. **Understand, cheaply.** Read `CLAUDE.md`, `docs/agent-map.md`, the issue with its brief and comments, then the code you own. Send wide questions to an Explore subagent. If the brief is wrong or impossible (a missing dependency, a held hotspot (`melon launch <issue> --role builder --check` names the holder), a conflict with a ground rule), **stop before writing code** and tell the orchestrator in ≤5 lines.
2. **Branch and open the PR early.**
   - Branch `<issue>-<slug>` from the latest `main`.
   - **M/H:** open a **draft** PR at the first push. **S:** open it **ready**; CI only runs on M/H.
   - Fill the PR template.
3. **Settle the design before code,** asking the change questions (melon-mode §3) as you choose, not after. Use the glossary's terms; a new or changed term goes in the glossary in this PR and under Decisions. Record each decision in the PR's Decisions as you make it: one line with its basis from the reasoning order (melon-mode §3), and the rejected alternative when it's hard to reverse. One that later work depends on also goes in the decision log: `melon decision add --for <issue>`.
4. **H: agree the tests before writing code. M: don't wait for the plan;** build from the acceptance criteria, and cover the reviewer's plan at hand-back (step 8).
   - **H: don't wait for the plan inside your turn,** and never poll `gh` for it. If the orchestrator's prompt doesn't already point you to a posted `TEST PLAN`, end your turn here with one line: `READY FOR PLAN #<n>`. The orchestrator wakes you when it's posted.
   - Read the plan, then reply on the issue: `PLAN AGREED`, or start with `PLAN DIFFERS` and list only the points where you read the issue differently, each with its reason.
   - Agreed: carry on. Differs: end your turn with `WAITING ON PLAN ANSWER #<n>`. One exchange; anything still open is the orchestrator's call, and it wakes you with the result.
5. **Checkpoint on what you can't settle alone.** End your turn with that list (≤10 lines) only when:
   - a decision is hard to reverse and the brief didn't settle it: a schema or stored format, a shared contract, or reversing a recorded decision;
   - you need a hotspot or the migration slot that other work in flight holds, any hotspot outside your owned paths (`melon launch` didn't check it), or a path that would raise the tier;
   - it takes an owner-only action (principle 9).

   **Decide everything else, record it and keep going:**
   - **Something the brief didn't name** (a new place for state, a data path, an extension point, a product-specific special case, a new pattern): choose by the reasoning order, and write it on the PR's System or Patterns line and under Decisions when you make it. The reviewer and the orchestrator read it there.
   - **A path outside your owned paths** that this issue needs: make the smallest edit there and list the path under Decisions, even if other work in flight owns it (a merge conflict is cheaper than a stop). It's a checkpoint only when the path is a hotspot or on a higher tier's floor (`hotspots` and `tiers` in `melon.config.json`).

   Problems you find elsewhere: file each with `melon finding "<title>" --area <x> --body "<one paragraph>"`, adding `--caused-by <pr>` when `git log`/`git blame` shows a merged PR introduced it; don't fix them. A finding lands `parked`, and the orchestrator decides whether it starts.
6. **Build milestone by milestone.**
   - Tests first: the agreed plan's (H), the acceptance criteria's (M), or the one that proves the fix (S). Docs, copy and config-value changes need no new test: say so in one line under Acceptance criteria.
   - **Between milestones, run only the tests you're working on.** You never run the full suite locally for M/H: CI runs it (step 8).
   - **Evidence is tests, not screenshots or videos.**
   - **At each milestone commit, check your context.** The commit hook runs `melon context` and speaks only when you're over `context.limit` or it couldn't check; without hooks, run `melon context <issue>` yourself. Over the limit (exit 1): this milestone is your stopping point, whatever the brief's size: don't start the next one. Write the hand-off by following **Pause** in `pickup-and-pause.md` (wip commit, push, the State block a stranger can continue from, `Data:`), and end your turn with ≤5 lines. The orchestrator hands the next milestone to a fresh builder. **Under the limit, commit, push and go straight on to the next milestone,** whatever the brief's size: a finished milestone isn't a reason to end your turn.
   - **Your own jobs** (a benchmark, a data run) run in the foreground when they fit in ~10 minutes. A longer one runs in the background: end your turn once with `RUNNING <job> #<n>`, and say nothing else until it finishes. A long test or check run is never one of them: push, and CI runs it.
7. **Read your own diff against the issue** before the hand-back checks: every acceptance criterion, the stop point, the Decisions, no debug code, no `TODO` without an issue number.
   - **Graduate each decision** this work implements (the brief's "Decisions this settles", and any decision-log entry you acted on) into the codebase: a test that fails if it's reversed, a type, a lint or gate rule, a ground rule, or a line in a reference doc. Add `D<n> → <where>` to the PR's Decisions, naming a test as `path › "test name"` when there is one (it survives later edits; `path:line` also works). `melon gate` fails if an open entry for your issue has no line, or if the file, line or test name doesn't exist.
   - Don't write decision logs, ADRs, specs or summaries into the repo.
8. **Hand back.**
   - **M: cover the test plan.** Read the `TEST PLAN` on the issue and give each `T<n>` a test. Where you read the issue differently, post one comment on the issue starting `PLAN DIFFERS`, a line per case with its reason, instead of a test; the reviewer and the orchestrator take it from there. No plan posted yet: end your turn with `WAITING ON PLAN #<n>`.
   - Merge the latest `main` in (never rebase a pushed branch, never force-push).
   - **M/H:** run `melon check --affected` on the committed head, then push. CI on the PR (`melon merge` starts it if nothing has) is the full check and the evidence; don't run `--full` locally. Checks it prints as "left to CI" are CI's, not passes.
   - **S:** run `melon check --record <pr>` on the committed head, which runs the checks for the changed paths and records them in one pass (`--affected --record` is refused).
   - Don't pipe either: its last line is the result. `INCOMPLETE` means a check couldn't run here; that's not a pass, and the record says so (merge runs CI for it). If it still fails after one fix, stop and say what fails and why in State.
   - Fill in Impact (the change questions, a line each: Idea and System for S, none for a docs-only S change, all of them for M/H) and Acceptance criteria, each with how it was checked. They record decisions you made while building. Set State to "ready for gate".
   - Run `melon gate <pr>`. The only failures left should be the reviewer's verdict or CI.
   - Final message: ≤10 lines, with the commands you ran, their results, checkpoint items and anything unconfirmed. Don't merge or mark the PR ready.
9. **Fix rounds** (M: one, H: up to two). Fix what was proven, each fix with a test that fails without it, and answer the rest on the PR. Re-run `melon check --affected` (S: `melon check --record <pr>` again) and let CI run the rest, also when merging `main` brought conflicts in shared code. Update State.

**A fix to shared tooling that's also landing from another PR:** copy it byte for byte, or wait for it.
