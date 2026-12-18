---
name: melon-audit
description: Whole-repo audit on a budget - a script flags suspect files, one model pass judges them (state-machines, style-drift, react-composition, privacy, docs-drift), in a melon-stack repo (one with melon.config.json). Use every 5 merges, before a deploy, or when the owner asks.
---

# melon-audit

**A script picks the files, and you judge only those.** A whole-repo read is the expensive way to audit; don't do it.

1. **Pick 1–2 audits, plus a `spot-check`.** Take the ones that ran longest ago (the last orchestrator hand-off on the direction record says which), or the ones the owner named. Before a deploy, always include `privacy`.
2. **Flag.** Run `melon audit <name>`. It prints the flagged files and lines, plus the question the model pass must answer. Scripts aim to catch everything, so expect false positives. If it says nothing was scanned (exit 1), the repo's `audits` config matches no file: that's a config fix, not a clean audit. (`spot-check` has no script; see the table.)
3. **Judge each flag.** Read only the flagged lines plus enough context to answer the question. Use an Explore subagent if a flag needs a cross-repo answer. Each flag ends as one of:
   - **finding:** a real problem, with evidence (`file:line` and a one-line why) and the smallest fix;
   - **noise:** why it's fine, in ≤1 line. If the same noise recurs, tune the scanner (a melon-stack issue).
4. **Extra checks the scripts can't do:**
   - `privacy`: confirm every API route is behind the auth guard. Read the router and its guard, not every handler.
   - `state-machines`: for each confirmed machine, list the states and transitions, and say whether an impossible combination can be reached.
5. **Output:**
   - File each finding with `melon finding "<title>" --area <x> --body "<one paragraph>"`; say in the paragraph when the fix needs a contract or a hotspot, so triage can tier it. It lands `parked` until the orchestrator triages it.
   - A **ground-rule break** (anything `CLAUDE.md`'s ground rules forbid, and always privacy, secrets and auth) is flagged to the orchestrator as "fix before the next feature merge".
   - Post **one** comment on the **direction** record: the audits run, flags vs findings, the issue links, and any finding that should become a lint (then run `melon-correct` on it).
   - Keep the comment to ≤15 lines.

## The audits
| Audit | The script flags | The model pass decides |
|---|---|---|
| `state-machines` | ≥3 boolean `useState` in a file; a status-like field compared against ≥3 string values across ≥2 files | Is it an implicit state machine? Can an impossible state be reached? Would one union + transition function be simpler? |
| `style-drift` | colour literals and non-hairline px outside the token files; token keys nothing references (including `var(--key)`) | Does it bypass the theme? Is the token truly orphaned? |
| `react-composition` | components over the line limit; effects that only set state; components with ≥10 props | Where would splitting, children/slots or derived state make it simpler? Only changes worth their diff. |
| `privacy` | outbound hosts not in `audits.allowedHosts`; env vars missing from `.env.example` | Does the host get user data? Is fetching polite? Is the env var documented? Plus the auth-guard check. |
| `docs-drift` | `§N` references to sections the rules doc (`audits.rulesDoc`) doesn't have | Which section is meant, and does the code still match it? |
| `spot-check` | nothing: pick one PR merged since the last audit, preferring H, and run `melon focus <pr> --diff` | Read its riskiest focus file as it is on `main` now. Is it correct, and do its tests protect what the PR's Decisions say they do? |
