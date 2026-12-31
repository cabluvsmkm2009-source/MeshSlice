import { describe, expect, test } from 'bun:test';
import { checkCoverage, parseLcov } from '../scripts/coverage-rules';

const rec = (file: string, lf: number, lh: number, fnf = 1, fnh = 1) =>
  `SF:${file}\nLF:${lf}\nLH:${lh}\nFNF:${fnf}\nFNH:${fnh}\nend_of_record\n`;

describe('coverage rules', () => {
  test('parses records and normalizes an absolute path', () => {
    const files = parseLcov(rec('/repo/src/renderer/theme.ts', 10, 8), '/repo');
    expect(files[0]).toEqual({ file: 'src/renderer/theme.ts', linesFound: 10, linesHit: 8, functionsFound: 1, functionsHit: 1 });
  });

  test('fails when components are missing from the report', () => {
    const files = parseLcov(rec('src/renderer/theme.ts', 10, 9) + rec('src/core/x.ts', 90, 90));
    const errors = checkCoverage(files);
    expect(errors.join('\n')).toContain('component files in coverage');
  });

  test('fails below a group or file floor and passes when all floors hold', () => {
    let text =
      rec('src/renderer/theme.ts', 10, 7) +
      rec('src/renderer/io.ts', 10, 7) +
      rec('src/renderer/worker-rpc.ts', 10, 7) +
      rec('src/core/x.ts', 1000, 1000, 1000, 1000);
    for (let i = 0; i < 25; i++) text += rec(`src/renderer/components/C${i}.tsx`, 10, 6, 2, 1);
    for (let i = 0; i < 4; i++) text += rec(`src/renderer/store-${i}.ts`, 10, 7, 2, 1);
    expect(checkCoverage(parseLcov(text))).toEqual([]);
    expect(
      checkCoverage(parseLcov(text.replace('src/renderer/io.ts\nLF:10\nLH:7', 'src/renderer/io.ts\nLF:10\nLH:3'))).join('\n'),
    ).toContain('io.ts');
  });
});
