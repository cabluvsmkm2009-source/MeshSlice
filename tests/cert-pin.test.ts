import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CERT_CHANGED, CertPins } from '../electron/cert-pin';

const dirs: string[] = [];
function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-pin-'));
  dirs.push(dir);
  const file = path.join(dir, 'pins.json');
  return { file, pins: new CertPins(file) };
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('printer certificate pins', () => {
  test('first use saves a pin, a repeat matches, a different cert is refused', () => {
    const { file, pins } = store();
    const a = { fingerprint256: 'AA:BB:'.repeat(16) };
    const b = { fingerprint256: 'BB:'.repeat(32) };
    expect(pins.check('bambu:b1:mqtt', a)).toBe('new');
    expect(pins.check('bambu:b1:mqtt', a)).toBe('match');
    expect(pins.check('bambu:b1:mqtt', b)).toBe('changed');
    expect(fs.readFileSync(file, 'utf8')).toContain('aabb');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  test('a missing or corrupt pin does not take over the store', () => {
    const { file, pins } = store();
    expect(pins.check('x', {})).toBe('missing');
    fs.writeFileSync(file, '{broken');
    expect(pins.check('x', { fingerprint256: 'a'.repeat(64) })).toBe('new');
    expect(CERT_CHANGED).toContain('secure connection');
  });

  test('forget clears one scope or a printer prefix', () => {
    const { pins } = store();
    pins.check('bambu:b1:mqtt', { fingerprint256: 'a'.repeat(64) });
    pins.check('bambu:b1:ftps', { fingerprint256: 'b'.repeat(64) });
    pins.check('bambu:b2:mqtt', { fingerprint256: 'c'.repeat(64) });
    pins.forget('bambu:b1:mqtt');
    expect(pins.check('bambu:b1:mqtt', { fingerprint256: 'd'.repeat(64) })).toBe('new');
    pins.forgetPrefix('bambu:b1:');
    expect(pins.check('bambu:b1:ftps', { fingerprint256: 'e'.repeat(64) })).toBe('new');
    expect(pins.check('bambu:b2:mqtt', { fingerprint256: 'f'.repeat(64) })).toBe('changed');
  });
});
