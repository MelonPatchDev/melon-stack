// How many tests a runner says it skipped. A suite can pass because its tests skipped themselves
// (no database, no key), and the exit code doesn't show it.

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
// Vitest: "Tests  1 passed | 3 skipped (4)". Jest: "Tests:  3 skipped, 1 passed, 4 total". A monorepo
// runner may put the package's name in front.
const TESTS_LINE = /(?:^|\s)Tests:?[ \t]+(\d+ [a-z]+(?:(?: \| |, )\d+ [a-z]+)*(?: \(\d+\))?)[ \t]*$/gm;
// node --test: "ℹ skipped 2" or, as TAP, "# skipped 2".
const NODE_LINE = /(?:^|\s)[ℹ#] skipped (\d+)[ \t]*$/gm;
// node's count leaves out suites skipped whole; each has its own line, as each skipped test does.
const NODE_MARK = /(?:^|\s)(?:﹣ .*|(?:not )?ok \d+ - .* # SKIP\b.*)$/gm;

const sum = (xs) => xs.reduce((n, x) => n + Number(x), 0);

/** Skipped tests in a check's output, all its runs added up; null when no runner's summary is in it. */
export function skippedTests(output) {
  const text = output.replace(ANSI, '').replace(/\r\n/g, '\n');
  const lines = [...text.matchAll(TESTS_LINE)].map((m) => /(\d+) skipped/.exec(m[1])?.[1] ?? 0);
  const node = [...text.matchAll(NODE_LINE)].map((m) => m[1]);
  if (!lines.length && !node.length) return null;
  return sum(lines) + (node.length ? Math.max(sum(node), [...text.matchAll(NODE_MARK)].length) : 0);
}
