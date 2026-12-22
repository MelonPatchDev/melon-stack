// Where a merged PR waited, from its timeline.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { covered, duration, events, waitsFor } from '../lib/waits.mjs';

const at = (min) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString();
const commit = (m) => ({ event: 'committed', committer: { date: at(m) } });
const mergeMain = (m) => ({ ...commit(m), parents: [{}, {}] });
const say = (m, body) => ({ event: 'commented', created_at: at(m), body });
const label = (m, event, name) => ({ event, created_at: at(m), label: { name } });
const run = (a, b) => ({ createdAt: at(a), updatedAt: at(b) });
const MIN = 60_000;
const sha = 'abcdef1';
const approve = `REVIEW VERDICT: APPROVE @ ${sha}`;
const changes = `REVIEW VERDICT: CHANGES @ ${sha} (1 blocking)`;

test('review adds up the rounds; merge runs from the approval, through re-approvals; ci is its CI part', () => {
  const pr = events([commit(0), commit(10), say(30, changes), commit(50), say(55, approve), mergeMain(70), say(72, approve)]);
  const w = waitsFor({ tier: 'm', mergedAt: at(100), pr, runs: [run(1, 5), run(60, 68), run(75, 90)] });
  assert.equal(w.review, (20 + 5) * MIN);
  assert.equal(w.merge, 45 * MIN);
  assert.equal(w.ci, (8 + 15) * MIN);
  assert.equal(w.ciRuns, 2);
  assert.equal(w.plan, null);
  assert.equal(w.owner, null);
});

test('code pushed after an approval ends it: the re-review counts, and merge runs from the new approval', () => {
  const pr = events([commit(0), say(10, approve), commit(200), say(300, approve)]);
  const w = waitsFor({ tier: 'm', mergedAt: at(310), pr });
  assert.equal(w.review, 110 * MIN);
  assert.equal(w.merge, 10 * MIN);
});

test('CHANGES after an approval restarts the merge wait at the next approval', () => {
  const pr = events([commit(0), say(10, approve), say(20, changes), commit(30), say(40, approve)]);
  const w = waitsFor({ tier: 'm', mergedAt: at(60), pr, runs: null });
  assert.equal(w.merge, 20 * MIN);
  assert.equal(w.ci, null); // unread runs are unknown, not zero
  assert.equal(w.ciRuns, null);
});

test('H: plan agreement, from the issue or the PR; an agreement before the plan does not count', () => {
  const issue = events([say(0, 'PLAN AGREED'), say(5, 'TEST PLAN for #1'), say(9, 'PLAN DIFFERS\n- T1')]);
  const pr = events([say(25, 'PLAN AGREED (settled by orchestrator)')]);
  assert.equal(waitsFor({ tier: 'h', mergedAt: at(60), pr, issues: [issue] }).plan, 20 * MIN);
  assert.equal(waitsFor({ tier: 'h', mergedAt: at(60), pr: [], issues: [issue] }).plan, null);
});

test('S: merge runs from the last recorded pass; no verdict means no review wait', () => {
  const pr = events([commit(0), say(5, `MELON CHECK: PASS @ ${sha} (affected: test)`), say(8, `MELON CHECK: FAIL @ ${sha} (x)`)]);
  const w = waitsFor({ tier: 's', mergedAt: at(20), pr, runs: [] });
  assert.equal(w.merge, 15 * MIN);
  assert.equal(w.ciRuns, 0);
  assert.equal(w.ci, null); // no run is not a fast run
  assert.equal(w.review, null);
});

test('owner: overlapping needs-owner labels are one wait; one still on ends at the merge', () => {
  const pr = events([label(10, 'labeled', 'needs-owner'), label(30, 'unlabeled', 'needs-owner'), label(12, 'labeled', 'tier:m')]);
  const issue = events([label(20, 'labeled', 'needs-owner')]);
  assert.equal(waitsFor({ tier: 'm', mergedAt: at(50), pr, issues: [issue] }).owner, 40 * MIN);
});

test('covered merges overlaps and clips; duration picks a readable unit', () => {
  assert.equal(covered([[5, 9], [0, 6], [1, 2], [20, 30]], 1, 25), 13);
  assert.deepEqual([null, 0, 5 * MIN, 120 * MIN, 72 * 60 * MIN].map(duration), ['—', '<1m', '5m', '2.0h', '3.0d']);
});
