/**
 * Runs the tests with coverage and fails when the total is below the limit.
 * `bun run test:coverage`
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Lowest share of lines and functions the tests must touch. */
const LIMIT = 0.9;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function totals(lcov: string): { lines: number; functions: number } {
  let linesFound = 0;
  let linesHit = 0;
  let functionsFound = 0;
  let functionsHit = 0;
  for (const line of lcov.split('\n')) {
    const [key, value] = line.split(':');
    const count = Number(value);
    if (key === 'LF') linesFound += count;
    else if (key === 'LH') linesHit += count;
    else if (key === 'FNF') functionsFound += count;
    else if (key === 'FNH') functionsHit += count;
  }
  return {
    lines: linesFound === 0 ? 1 : linesHit / linesFound,
    functions: functionsFound === 0 ? 1 : functionsHit / functionsFound,
  };
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const folder = mkdtempSync(path.join(tmpdir(), 'meshslice-coverage-'));
let exitCode = 0;
try {
  const run = spawnSync(
    process.execPath,
    ['test', '--timeout', '30000', '--coverage', '--coverage-reporter=lcov', `--coverage-dir=${folder}`],
    { cwd: root, stdio: 'inherit' },
  );
  if (run.status !== 0) {
    exitCode = run.status ?? 1;
  } else {
    const { lines, functions } = totals(readFileSync(path.join(folder, 'lcov.info'), 'utf8'));
    console.log(`Coverage: ${percent(lines)} of lines, ${percent(functions)} of functions (limit ${percent(LIMIT)}).`);
    if (lines < LIMIT || functions < LIMIT) {
      console.error(`Coverage is below the limit of ${percent(LIMIT)}. Add tests for the new code.`);
      exitCode = 1;
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
process.exitCode = exitCode;
