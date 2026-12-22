## Brief
<!-- Written once by the orchestrator (or melon-concept), at design time. The builder starts from this instead of reading every doc.
S tier: Goal, Serves, Done check and Owned paths are enough; add other fields only when they apply. -->
**Goal:** <!-- one or two sentences: what users get, and for which persona -->
**Asked for:** <!-- who asked, why, and the urgency they stated; input for the orchestrator's order, not an order. Omit for work the orchestrator planned itself -->
**Serves:** <!-- the MVP item (direction record) or user story this delivers --> **Why now:** <!-- the user-visible or risk outcome that makes it due now --> **If we don't:** <!-- the consequence. A brief that can't fill this line isn't started -->
**Done check:** <!-- something that can pass or fail: the tests, a command and its expected output, a budget -->
**Tier:** tier:<s|m|h>, because <!-- above the lowest eligible tier, the risk the paths don't show; melon launch warns when this only restates paths -->
**Expected size:** <!-- small | medium | large; medium and large builds commit and push at each milestone -->
**Depends on:** <!-- #n, #m (closed before this can start), or "none" -->
**Owned paths:** <!-- globs; they set the scope and what can run in parallel. The builder may make a small edit elsewhere and lists it on the PR; a hotspot or a path that raises the tier is a checkpoint -->
**Copies of this rule:** <!-- for a change to documented behaviour: every other place the rule is stated (other languages, log texts, docs), each owned here or filed as a follow-up before this starts; "none" if none -->
**Stop point:** <!-- what not to build here, and the interface or fixture to build against instead -->
**Hotspots it may touch:** <!-- from melon status; "none" if none -->
**System and long term:** <!-- new state, contracts or data paths this adds, who else they affect, and what it will make hard to change later; "none" if none -->
**UX effect:** <!-- what each persona sees differently -->

### Design and rule excerpts
<!-- Quote only what applies, with file:line for every claim about the code: the design decisions from the parent work item, open decision-log entries (D<n>), rules-doc sections, glossary terms, ground rules. -->

### Decisions this settles
<!-- Decision-log entries this work implements, and where each graduates to (a test, type, lint, ground rule or reference doc). -->

### Acceptance criteria
- [ ] <!-- testable; becomes the reviewer's TEST PLAN for M/H -->
