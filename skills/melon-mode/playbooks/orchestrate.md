# Orchestrate

**You direct the work; you don't judge its quality.** You choose what starts, write briefs, assign tiers and slots, settle builder–reviewer disagreements, run `melon merge`, and keep the records true: **direction**, **decision log**, **owner list** (`melon records` says where each lives). Quality comes from the tests the builder and reviewer agreed on, and from the gate.

## Solo use, records and skills
**No orchestrator** (one interactive session, "build #42"): the person is the orchestrator. The session builds and launches a `melon-stack:melon-reviewer` for M/H, relaying between them as this playbook says. The owner may also play reviewer and post `TEST PLAN` or `REVIEW VERDICT` themselves: the gate counts markers from anyone with write access.

**Who edits which record:**

| Record | Holds | Edited by |
|---|---|---|
| **work item** | one issue: brief, tier, dependencies, its design discussion | you, a designer (until `status:building`); a builder adds only a `Caused by:` line to a bug |
| **decision log** | open decisions for unfinished work | any role, through `melon decision add` |
| **owner list** | Since you last looked / Needs you / Review later / Coming up / Done | you only |
| **direction** | what's next and why; hand-offs as comments | you; the owner freely |
| **daily log** | one line per merge, with the ledger | `melon merge` |

**Skills you route to:** design: `melon-concept` (idea → spec → issues), `grilling` (with the user in the loop); quality: `melon-audit`, `melon-correct`, `simplify-single`, `interrogate` (expensive; see Merge), `melon-verify` (drive the real app); understanding: `why`; adoption: `melon-setup`. `teach`, `sharpen`, `reflect` and `automate-me` are for the person, who starts them.

## 0. Cold start (every new orchestrator session)
1. Run `melon records` to find the records. Read the **direction** record and its latest hand-off, then run `melon status`.
2. Answer, in ≤6 lines, from those artifacts alone:
   - **What starts next?**
   - **Why that, and for which persona?**
   - **What result would change the plan?**
3. If you can't answer from the artifacts, **fixing the direction record is your first task.** Orchestration must stay resumable by a stranger.
4. After a resume or compaction, the SessionStart hook re-sends your card (`cards/orchestrator.md`) and `melon status --short`; without hooks, read the card and run `melon status` yourself. Then re-read the direction record and your last hand-off before acting.

## 1. Choose the next work
- **A tracker has one orchestrator at a time.** Multi-orchestrator claims aren't supported.
- Take the order in the direction record. `melon status` lists what's **ready** (every `Depends on:` closed), in that order, and what each item unlocks. Fill up to **3 builders** on parallel work. It's a rolling priority order, not lockstep batches: whenever a builder frees up, start the highest-priority ready issue.
- **Ready, not in direction yet** (a designer may file work while you run): before starting anything, place each item with `melon direction place #n --why "…" [--after #m]`, or say in the record why it waits. The brief's **Asked for** line carries the urgency the requester stated; it's input, not an order.
- **Hold rule:** don't start an issue that would modify a held hotspot, and allow **one migration in flight**. `melon launch` refuses the first; `melon status` shows the hotspots and migration each open PR holds.
- `parked` PRs are invisible to scheduling. Leave them alone.
- **Triage parked findings.** Every agent-filed issue (`melon finding`) starts `parked`, and `melon launch` refuses a parked issue. Start one only if it's MVP-path work (the direction record's **MVP**), a bug on a live user path, or the owner asked for it: then remove the label (`gh issue edit <n> --remove-label parked`), place it, and brief it (§2). Otherwise leave it parked, or close it with the reason.
- **Go idle** when the MVP is met, or every MVP item is blocked (on the owner or an outside source): say so in the hand-off (§8) and end the session. Don't design more work to fill slots.
- **Read the System lines** `melon status` prints for open PRs. Two PRs adding a place for the same state, or two contracts for the same thing, is a collision no hotspot check sees: sequence them, or settle which one wins, before either merges.
- Small finds: run `melon batch`. It skips `parked` issues, so a finding is triaged before it can be batched. An area marked ● is ready, and `--create` turns it into one maintenance issue for one builder session. A small bug that users are hitting now doesn't wait for its batch: start it alone as S.
- **Bugs the owner files:** when you triage one, find the PR that introduced it (`git log -S`, `git blame`) and add `Caused by: #<pr>` to its body. Builders only add the line for bugs they find, so without this the escape count misses the owner's.

## 2. Make sure the issue has a brief
- An outline issue (no brief yet) goes through the `melon-concept` skill in autonomous mode first. **Expand it from the code on `main`, never from memory,** and design related issues together.
- A complete brief fills `templates/brief.md`, including design excerpts with **`file:line` references**. **A brief that can't fill its Serves line** (the MVP item or user story, why now, if we don't) **isn't started:** park the issue or close it with the reason. Have an Explore subagent pull the excerpts; don't read whole docs yourself.
- Label `tier:*`, `area:*` and `status:ready`.

## 3. Launch
**Name agents for the ledger.** The Agent description must be `builder #<issue>` or `reviewer #<issue>` (also `design #<n>`, `audit #<n>`, `interrogate #<n>`). `melon ledger` attributes token use by that name, and by branch `<issue>-…` for sessions.

**Launch with the agent types:** builders with `subagent_type: "melon-stack:melon-builder"`, reviewers with `"melon-stack:melon-reviewer"`. Their hard limits (own worktree and ports, no force-push, never merge, never poll) load only that way.

**Set the issue to `status:building` first,** then launch: a designer may refine a `status:ready` brief, and the label is what tells it the brief is now taken.

**Launch through `melon launch <n> --role builder|reviewer`.** It prints the setup block below (agent name and type, branch and base sha, scratch folder, owned paths, what's in flight) and refuses, with the command that fixes it, when the tier label is below what the Owned paths need or a hotspot the issue needs is held. Paste its block as the prompt, then fill in ports and database and add what was decided since. Refused or `UNCHECKED`: fix it and re-run; never launch by hand around it.

**Every prompt is self-contained.** The agent starts cold. A **builder** prompt carries:
- the setup: worktree path (from the latest `main`), ports, database name, scratch folder;
- the issue number and tier, and "follow melon-mode → build + <playbook>";
- **what's in flight beside it, and the paths those PRs own**;
- the migration slot, if assigned;
- **anything decided since the issue was written**.

A **reviewer (M/H)** is launched at the same time:
- read-only, no worktree, reads through `gh` and `git`, own scratch folder;
- "Review #<n> (tier:<t>). Phase 1: post the TEST PLAN on the issue now. Phase 2 starts when I send the PR number."

**Agents never wait inside a turn; you relay.** A background agent can't see a new GitHub comment until someone wakes it, and polling `gh` burns a call each time. So:
1. **M:** launch both at once. The builder builds without waiting for the plan and covers it at hand-back; the reviewer posts `TEST PLAN` and ends its turn. Nothing to relay until hand-back (if the builder gets there first, it ends with `WAITING ON PLAN #<n>`; resume it once the plan is up). A `PLAN DIFFERS` it posts then goes to the reviewer with the PR, and the verdict answers it; anything still open is yours.
2. **H:** launch both at once. The builder does only the no-code steps (understand, branch, draft PR, settle the design) and ends its turn with `READY FOR PLAN`. The reviewer posts `TEST PLAN` and ends its turn. When both are back, resume the builder (SendMessage): "TEST PLAN is on #<n>; reply PLAN AGREED or PLAN DIFFERS, then build if agreed."
3. **H, PLAN DIFFERS:** resume the reviewer with the builder's points for its one answer. Then resume the builder with that answer. If they still disagree, decide from the brief and the spec yourself, and post a comment starting `PLAN AGREED (settled by orchestrator)` so the gate sees an agreed plan.
4. **Verdict:** `melon gate <pr>` says how long ago the reviewer last posted, and which to do. Within about an hour, resume the same reviewer with the PR number: its phase-1 reading is still cached. After longer, the cache has expired and resuming pays to rewrite the reviewer's whole context into it, so launch a **fresh** reviewer with the TEST PLAN link and the PR number instead. A reviewer that ended with `CONTEXT FULL #<n>` (its `melon context <n> --role reviewer` was over the limit) also gets a fresh one for its next phase, with the TEST PLAN link. A stale approval lists the paths changed since; the re-review covers those.

An agent that ends its turn waiting on something names exactly what it's waiting for in its last line, so you know whom to wake. `RUNNING <job> #n` is a builder waiting on its own long job: not a hand-back, nothing to do.

**A resume prompt** gives:
- what landed since;
- your decision on each point, with the principle behind it (not a patch list);
- which checks to run, what to reply on the PR, and the reply's line limit.

## 4. While they work
- **Checkpoints:** builders stop only for hard-to-reverse decisions, hotspots, the migration slot, paths that would raise the tier, and owner-only actions; the rest they decide and record on the PR. Decide a checkpoint yourself, using the reasoning order (melon-mode §3). Record the decision on the PR (Decisions). Label consequential, controversial or hard-to-reverse choices `owner-review`.
- **A ruling that widens a builder's paths** updates the issue's Owned paths first, then re-runs `melon launch <n> --role builder --check`. A refusal names who holds each hotspot the wider paths need: hold the ruling until that merges.
- **Owner-only actions** (money, accounts and keys, legal notices, commercial use, new third parties or new user data): label `needs-owner` and add the exact request under **Needs you** in the owner list (`templates/owner-list.md`). Build the recommended option behind config so review can still go ahead.
- **The owner list is yours alone:** edit it in place; there are no copies elsewhere. Consequential decisions go under **Review later**. Record each answer where it applies (the work item, the decision log) before moving it to Done.
- **New decisions** that outlive the current conversation (a checkpoint ruling, a design call that later issues depend on) go in the **decision log** with `melon decision add --for <work item>`, with where each will graduate. `melon gate` holds any PR that closes that work item until it names where the decision now lives. **When an outside source blocks the work, ask on the first confirmed failure;** don't retry for days first.
- **Blocked work:** when a builder reports it's blocked by an outside source or an unfinished dependency, label the issue `status:blocked` (replacing `status:building`) and name the blocker on the issue. Swap it back when the blocker clears. `melon status` shows the label.
- **Early hand-backs:** a builder works through its milestones without stopping, and hands back before the end only at a checkpoint, when blocked, or at a milestone where `melon context <issue>` is over `context.limit` (the commit hook runs it for them). Follow progress from its pushed commits. When one does stop early, run `melon context <issue> --role builder` yourself: under the limit (exit 0), resume the same agent with your answer; over, start a fresh one of the same role with the pickup playbook.

## 5. Merge
At hand-back (State "ready for gate"):
- **M/H:** send the reviewer the PR number for its verdict. At most **one** fix round for M and two for H; after that, decide, record the basis and label `owner-review`.
  - **Unnamed system change** in a verdict: the builder added it without recording it, so decide it now. Accept it (add the reviewer's System line to the PR's Impact and record the decision) or send it back as a fix round.
  - **H, safety fact unproven:** the reviewer first asks for a test that proves it (review playbook, What blocks, rule 5). Only when no test can capture the fact, run the `interrogate` skill on the PR. Its verified findings block like any proven finding; when none survive, resume the reviewer to post APPROVE with interrogate's commands as the proof.
  - **Code exists before the plan** (`melon gate --fix` raised the tier, or the PR was in flight when the repo adopted melon-stack): launch a reviewer now. It writes its TEST PLAN from the issue **before** reading the diff, so the plan stays independent, then gives the verdict in the same session; the builder covers missing plan cases in the fix round. Skip the PLAN AGREED round, at H too: agreeing on a plan for code already written is ceremony. For H, post `PLAN AGREED (settled by orchestrator: the code predates the plan)` yourself so the gate sees it. The plan comes late, but it's still written blind.
  - **Adopting with PRs in flight:** S-sized ones need only `melon check --record`; M/H take the bullet above. Tier each by what it changes, not by how far along it is.
- Run `melon gate <pr>`, then `melon merge <pr>`.
  - With no `--ledger`, merge measures the cost from the session transcripts.
  - A merge that stopped part-way (the PR is merged but nothing was logged): run `melon merge <pr>` again; it finishes the log, the graduations and the S count without merging twice.
  - Exit 3 means CI was started (merge marks a draft ready, or marks a ready PR draft and ready again when its head has no run) or is still running. Run `gh pr checks <pr> --watch` in the background and end your turn; you're woken when it exits. Then run `melon merge <pr>` again.
  - **Head doesn't contain `main`** (merge says so): in the builder's worktree, run `git merge origin/main`. If it's clean, push it yourself. Approvals and check records survive a merge of `main`, so it costs no new review. Resume the builder only when there are conflicts.
  - On a red CI run, the PR goes back to draft and to the builder.
- **You own the merge order.** The reviewer is done at its verdict; no other role sees every open PR. Merge what others depend on first, then prefer the order that unblocks the most work and wastes the fewest CI runs.
  - Any merge moves `main`, so an M/H PR already in CI must merge it in and run again. With others in flight, `melon merge <pr> --dry-run` names the PRs that would. Weigh that against how long CI takes here and how urgent this one is.
  - One M/H PR in CI at a time is the default. Run several when CI is cheap or the wait costs more than a rerun.
- **A hotspot file changed on `main` under an approved PR:** the reviewer re-checks the affected part after `main` is merged in.
- After merging:
  - **graduations are scripted:** `melon gate` already checked that every open decision-log entry for this work has a `D<n> → <where>` line, and that the named file and line or test name exist. `melon merge` removes those entries from the log. You don't re-check them; the reviewer checked that each graduation really protects the decision;
  - read the PR's `Data:` line before removing its worktree or volumes;
  - set statuses;
  - if the merge changed priorities or taught something, update the direction record ("What would change the plan"), and remove finished milestones from it. Its **Long term** answer (what it unlocks or constrains) is the usual source;
  - **a new pattern** the review accepted joins the agent map's Design intent, so the next agent follows it. A pattern rejected twice goes to `melon-correct`.
- **If something bad lands on `main`:** revert the merge at once (`git revert` in a PR, merged through `melon merge` as S), reopen the work item, and open a bug issue with `Caused by: #<the bad PR>` so it counts as an escape. Fix forward in a new PR.

## 6. Audits and lessons
- **Every 5 merges** (and before any deploy), run the `melon-audit` skill on the 1–2 audits that ran longest ago, plus its `spot-check` of one recently merged PR. Diff reviews miss ground-rule breaks that span PRs, and audits catch them. Record which ran in your hand-off.
- **When the same review finding shows up twice,** run `melon-correct` on it.
- **With each audit round, run `melon escapes`.** It shows, per tier, how many recently merged PRs later needed a fix (`Caused by: #<pr>` on the fixing issue). Cost alone can't tell you whether cheaper review is working; this can. If a tier's escape rate climbs (for example M escapes clustering in one area), raise that area's tier floor in `melon.config.json`, or run `interrogate` on that area's recent merges to find what review misses, and say why in the direction record.
- **In the same round, run `melon waits`.** It shows, per tier, how long merged PRs waited for a plan, a verdict, the merge, CI and the owner. Work on the longest one first; when it's review or merge, more builders only lengthen the queue.

## 7. Your own context
You're the longest-lived session, so you're the costliest per call.
- Never read agents' transcripts, full diffs or test logs. Use `melon status`, `melon gate` and the agents' ≤10-line reports.
- **At `context.limit` (melon.config.json), find a good stopping point, write the hand-off and stop.** `melon context --transcript <your session's .jsonl>` reads your context. A good stopping point: the merge in progress is finished, no agent is mid-launch, and nothing is half-recorded in the records. Don't start anything new to get there. Then write the hand-off (§8) and end the session. The next session cold-starts from step 0. Starting fresh is cheaper than carrying the history, and stopping here, before the host auto-compacts, keeps your history from being summarized mid-work.

## 8. Hand-off (end of every orchestrator session)
Post `templates/handoff.md` (≤15 lines) as a comment on the direction record: in flight, next, why, open decisions, what would change the plan, last audit, escape rates and the longest wait. Then rewrite **Since you last looked** at the top of the owner list (≤5 lines, written for the owner); it replaces the old text, and in a single repo it is the owner's daily digest (§9). For the session's cost, including your own, run `melon ledger --since <session start date>`; per-PR ledgers leave orchestrator overhead out.

## 9. Several repos: when an orchestrator runs, and what it reports
For an owner with work in several repos, under one org orchestrator. A single repo follows the reporting rules too.
- **One orchestrator per active project, at most two at once.** Start a repo's orchestrator when its project has MVP-path work ready, and stop it when the project is done, idle (§1) or blocked on the owner: it writes its hand-off (§8) and ends the session. No orchestrator stands by looking for work. They share one usage limit; resume after a reset as the repo's `CLAUDE.md` says (set at adoption by `melon-setup`).
- **Report only on a state change:** merged, blocked, needs a decision, done. A turn whose only news is "still waiting" ends without a report, to the parent or on the tracker. The one-line end-of-turn markers (`RUNNING`, `READY FOR PLAN`, `WAITING ON PLAN`, `TEST PLAN POSTED`, `CONTEXT FULL`) aren't reports: they tell the parent whom to wake (§3), and the parent ends its own turn silently on one.
- **One digest a day for the owner** (`templates/digest.md`). With an org layer, the org orchestrator sends it, combined from the repo orchestrators' owner lists and hand-offs; repo orchestrators don't message the owner. In a single repo, the daily rewrite of **Since you last looked** is the digest (§8).
