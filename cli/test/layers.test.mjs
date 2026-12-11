// Dependency direction inside the CLI: commands use lib, never the other way round.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib');

test('no cli/lib module imports from cli/commands', () => {
  const offenders = readdirSync(LIB)
    .filter((f) => f.endsWith('.mjs'))
    .flatMap((f) =>
      readFileSync(join(LIB, f), 'utf8')
        .split('\n')
        .map((line, i) => ({ at: `cli/lib/${f}:${i + 1}`, line }))
        .filter(({ line }) => /(\bfrom\s*|\bimport\s*\(?\s*)['"][^'"]*\/commands\//.test(line)),
    )
    .map(({ at, line }) => `${at}: ${line.trim()}`);
  assert.deepEqual(offenders, []);
});
