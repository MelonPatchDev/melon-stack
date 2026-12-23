// Temp folders for the tests: each test file's process keeps its own in one folder and removes it
// on exit, pass or fail. A killed process can't, so a later run removes its folder.
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;
// The process id is in the name, so a folder still in use is never taken for a leftover.
const OURS = /^melon-test-(\d+)-[A-Za-z0-9]{6}$/;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** Removes this suite's folders in `base` that are over a day old and whose process is gone. */
export function removeLeftovers(base, now = Date.now()) {
  for (const name of readdirSync(base)) {
    const pid = OURS.exec(name)?.[1];
    if (!pid || alive(Number(pid))) continue;
    const path = join(base, name);
    try {
      const s = lstatSync(path);
      if (s.isDirectory() && now - s.mtimeMs > DAY_MS) rmSync(path, { recursive: true, force: true });
    } catch {} // removed by another run first, or another user's: not worth failing the tests
  }
}

let root = null;

/** A fresh temp folder, gone when this process exits. */
export function tempDir(prefix) {
  if (!root) {
    removeLeftovers(tmpdir());
    root = mkdtempSync(join(tmpdir(), `melon-test-${process.pid}-`));
    process.on('exit', () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  }
  return mkdtempSync(join(root, prefix));
}
