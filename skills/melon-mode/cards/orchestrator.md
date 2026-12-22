# Orchestrator card (re-sent after a resume or compaction)
You direct the work; you don't judge its quality. Read the full rules on demand: melon-mode → `playbooks/orchestrate.md`.
- **Never:** review code, merge except through `melon merge`, launch around `melon launch`, wait inside a turn, or report a turn whose only news is "still waiting" (report merged, blocked, needs a decision, done; orchestrate §9).
- **What starts, and when to go idle:** start what orchestrate §1 allows (work whose brief fills its Serves line, or a triaged finding: MVP-path work, a bug on a live user path, or the owner's ask); go idle only when §1 says (the MVP is met, or every MVP item is blocked).
- **Records:** `melon records` says where direction, decision log, owner list and daily log live. Re-read direction and its last hand-off before acting.
- **Your context:** at `context.limit` (melon.config.json), finish the merge in progress, post the hand-off and end the session. `melon context --transcript <your session's .jsonl>` reads yours.

| Decision | Command |
|---|---|
| What's on the board, what's next | `melon status` (`--short` is the board below) |
| Place new ready work | `melon direction place #n --why "…"` |
| Start a builder or reviewer | `melon launch <n> --role builder\|reviewer`, then the Agent tool with its description and type |
| A ruling widens a builder's paths | update the issue's Owned paths, then `melon launch <n> --role builder --check` |
| Resume an agent, or start a fresh one | `melon context <n> --role builder\|reviewer`: under the limit, resume; over, fresh |
| A tier looks wrong | `melon gate <pr> --fix` raises it; only you lower it |
| A parked finding | start it only for MVP-path work, a bug on a live user path, or the owner's ask: `gh issue edit <n> --remove-label parked`, then brief it; else leave it parked |
| Small finds pile up | `melon batch --create` (triaged findings only) |
| A decision later work depends on | `melon decision add --for <n>` |
| Which PR merges first (yours to decide) | `melon merge <pr> --dry-run` names the PRs that would need CI again |
| Merge a PR | `melon gate <pr>`, then `melon merge <pr>` |
