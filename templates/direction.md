# Direction

<!-- The body of the direction record (by default a GitHub issue labelled `direction`; orchestrator hand-offs are its comments). It looks forward only: what's next and why. When a milestone is done, its section goes; the code is the record of what was built.
The orchestrator keeps it current, and the owner edits it freely. `melon status` reads the order from "Why this order" only (mentions elsewhere don't place an item); add to it with `melon direction place`. A fresh orchestrator reads it first and must be able to answer: what starts next, why, and what would change the plan. Keep it to about one page. -->

## Now: <milestone name>
**For:** <persona> · **Outcome:** <what they can do at the end that they can't now>

## MVP
<!-- What "done" means for this repo's current milestone: a feature set and the exit test that says it's met. Never a duration or a date. When the exit test passes, or every MVP item is blocked, the repo goes idle (orchestrate playbook §1). -->
- **Features:** <feature> · <feature> · …
- **Exit test:** <a check anyone can run or observe that passes only when the features work for the persona>

## Why this order
1. #<work item>: <why it comes first; what it unlocks>
2. …

## Bets
<!-- What we believe that makes this plan right. Each one is something a merge or real data can confirm or break. -->
- <bet> · confirmed by: <signal>

## What would change the plan
- If <result/signal>, then <what moves up, down or out>.

## Open questions
- <question> · decides: <owner|orchestrator> · by: <event>

## After this
<!-- The next milestone or two, in a line each. Not a backlog. -->
