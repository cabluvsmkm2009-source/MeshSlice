/**
 * Runs the tests with coverage and fails when the total, a group or a file is
 * below its limit. `bun run test:coverage`
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCoverage, parseLcov } from './coverage-rules';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
    const files = parseLcov(readFileSync(path.join(folder, 'lcov.info'), 'utf8'), root);
    const linesFound = files.reduce((total, item) => total + item.linesFound, 0);
    const linesHit = files.reduce((total, item) => total + item.linesHit, 0);
    const functionsFound = files.reduce((total, item) => total + item.functionsFound, 0);
    const functionsHit = files.reduce((total, item) => total + item.functionsHit, 0);
    const components = files.filter((item) => item.file.startsWith('src/renderer/components/') && item.linesHit > 0).length;
    const lines = linesFound === 0 ? 0 : linesHit / linesFound;
    const functions = functionsFound === 0 ? 0 : functionsHit / functionsFound;
    console.log(
      `Coverage: ${percent(lines)} of lines, ${percent(functions)} of functions; ${components} component files with executed lines.`,
    );
    const errors = checkCoverage(files);
    for (const error of errors) console.error(error);
    if (errors.length > 0) {
      console.error('Coverage is below the limits. Add tests for the uncovered code.');
      exitCode = 1;
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
process.exitCode = exitCode;
