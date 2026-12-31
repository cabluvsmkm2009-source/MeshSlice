import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';

describe('release documents', () => {
  test('README points at the latest release, not a fixed old build', () => {
    const readme = fs.readFileSync('README.md', 'utf8');
    expect(readme).toContain('releases/latest');
    expect(readme).not.toMatch(/releases\/(tag|download)\/v0\.8\.1/);
  });
});

test('the release workflow checks for the signature before making a draft', () => {
  const wf = fs.readFileSync('.github/workflows/release.yml', 'utf8');
  const guard = wf.indexOf('test -s release/latest.json.sig');
  const create = wf.indexOf('gh release create');
  expect(guard).toBeGreaterThan(-1);
  expect(guard).toBeLessThan(create);
});

test('release workflow passes code-signing secrets to the packages job', () => {
  const wf = fs.readFileSync('.github/workflows/release.yml', 'utf8');
  for (const key of ['MESHSLICE_MAC_IDENTITY', 'MESHSLICE_MAC_NOTARY_PROFILE', 'MESHSLICE_WIN_CERT', 'MESHSLICE_WIN_CERT_PASSWORD']) {
    expect(wf).toContain(key);
  }
});

test('hardware validation checklist has required sections', () => {
  const doc = fs.readFileSync('docs/hardware-validation.md', 'utf8');
  for (const heading of [
    'Printer and firmware',
    'Connection',
    'Pause, resume and cancel',
    'Emergency stop',
    'Camera',
    'Signed by',
    'Date',
  ]) {
    expect(doc).toContain(heading);
  }
  expect(fs.readFileSync('README.md', 'utf8')).toContain('docs/hardware-validation.md');
});
