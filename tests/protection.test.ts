import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deletePrinterSecret, loadSecrets, savePrinterSecret, type SecretCodec } from '../electron/secrets';
import { printStatusDetail, trayStatusOf } from '../src/renderer/print-status';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';

const dirs: string[] = [];

async function tempSecretFile(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-secret-test-'));
  dirs.push(dir);
  return path.join(dir, 'printer-secrets.json');
}

/** A reversible stand-in for the OS keychain. The real one is Electron safeStorage. */
function fakeCodec(available = true): SecretCodec {
  return {
    available: () => available,
    encrypt: (text) => `enc:${Buffer.from(text, 'utf8').toString('base64')}`,
    decrypt: (data) => {
      if (!data.startsWith('enc:')) return null;
      return Buffer.from(data.slice(4), 'base64').toString('utf8');
    },
  };
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('printer secrets in the OS keychain store', () => {
  test('tokens are encrypted on disk and come back by printer id', async () => {
    const file = await tempSecretFile();
    const codec = fakeCodec();
    const res = await savePrinterSecret(file, codec, 'p1', { apiKey: ' octo-secret ', obicoToken: ' obico-secret ' });
    expect(res.ok).toBe(true);
    const raw = await fs.readFile(file, 'utf8');
    expect(raw).not.toContain('octo-secret');
    expect(raw).not.toContain('obico-secret');
    expect(raw).toContain('enc:');
    expect(await loadSecrets(file, codec)).toEqual({
      p1: { apiKey: 'octo-secret', obicoToken: 'obico-secret' },
    });
    // A different codec (wrong keychain) cannot read the values.
    const wrong: SecretCodec = { ...codec, decrypt: () => null };
    expect(await loadSecrets(file, wrong)).toEqual({ p1: { unreadable: true } });
  });

  test('empty tokens remove the entry, and delete removes all tokens of a printer', async () => {
    const file = await tempSecretFile();
    const codec = fakeCodec();
    await savePrinterSecret(file, codec, 'p1', { apiKey: 'a', obicoToken: 'b' });
    await savePrinterSecret(file, codec, 'p2', { apiKey: 'c' });
    // Several printers saved at the same moment: every token is kept.
    const many = await Promise.all(['a', 'b', 'c', 'd'].map((id) => savePrinterSecret(file, codec, `many-${id}`, { apiKey: id })));
    expect(many.every((r) => r.ok)).toBe(true);
    expect(Object.keys(await loadSecrets(file, codec)).filter((id) => id.startsWith('many-'))).toHaveLength(4);
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => deletePrinterSecret(file, `many-${id}`)));
    expect(Object.keys(await loadSecrets(file, codec))).toEqual(['p1', 'p2']);
    const cleared = await savePrinterSecret(file, codec, 'p1', { apiKey: '', obicoToken: '' });
    expect(cleared.ok).toBe(true);
    expect(Object.keys(await loadSecrets(file, codec))).toEqual(['p2']);
    await deletePrinterSecret(file, 'p2');
    expect(await loadSecrets(file, codec)).toEqual({});
  });

  test('without an OS keychain nothing is written to disk', async () => {
    const file = await tempSecretFile();
    const res = await savePrinterSecret(file, fakeCodec(false), 'p1', { apiKey: 'secret' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('keychain');
    await expect(fs.readFile(file, 'utf8')).rejects.toThrow();
  });

  test('an async keychain works for save and load, and a failed decrypt skips only that entry', async () => {
    const file = await tempSecretFile();
    const base = fakeCodec();
    const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 1));
    const codec: SecretCodec = {
      available: () => later(true),
      encrypt: (text) => later(base.encrypt(text) as string),
      decrypt: (data) => later(base.decrypt(data) as string | null),
    };
    expect((await savePrinterSecret(file, codec, 'p1', { apiKey: 'one' })).ok).toBe(true);
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ bad: { data: 'nope' }, ...data }));
    expect(await loadSecrets(file, codec)).toEqual({ bad: { unreadable: true }, p1: { apiKey: 'one' } });
    const off: SecretCodec = { ...codec, available: () => later(false) };
    expect((await savePrinterSecret(file, off, 'p2', { apiKey: 'two' })).ok).toBe(false);
    expect(await loadSecrets(file, off)).toEqual({ bad: { unreadable: true }, p1: { unreadable: true } });
    const broken: SecretCodec = { ...codec, encrypt: () => Promise.reject(new Error('locked')) };
    const failed = await savePrinterSecret(file, broken, 'p3', { apiKey: 'three' });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('locked');
  });

  test('keys that a locked keychain cannot read are named, and stay when the printer is saved without them', async () => {
    const file = await tempSecretFile();
    const open = fakeCodec();
    const locked: SecretCodec = { ...open, available: () => false, decrypt: () => null };
    await savePrinterSecret(file, open, 'p1', { apiKey: 'kept', obicoToken: 'too' });
    expect(await loadSecrets(file, locked)).toEqual({ p1: { unreadable: true } });
    expect(await loadSecrets(file, { ...open, decrypt: () => null })).toEqual({ p1: { unreadable: true } });
    // The window never had the keys, so it sends none.
    expect((await savePrinterSecret(file, locked, 'p1', {})).ok).toBe(true);
    expect((await savePrinterSecret(file, open, 'p1', {})).ok).toBe(true);
    expect(await loadSecrets(file, open)).toEqual({ p1: { apiKey: 'kept', obicoToken: 'too' } });
    // One key typed again: the other one is not lost.
    expect((await savePrinterSecret(file, open, 'p1', { apiKey: 'new' })).ok).toBe(true);
    expect(await loadSecrets(file, open)).toEqual({ p1: { apiKey: 'new', obicoToken: 'too' } });
    // One key cleared by a person: only that one goes.
    expect((await savePrinterSecret(file, open, 'p1', { obicoToken: '' })).ok).toBe(true);
    expect(await loadSecrets(file, open)).toEqual({ p1: { apiKey: 'new' } });
  });

  test('dev runs and packaged builds use the same app name, so they share the keychain key', async () => {
    const pkg = JSON.parse(await fs.readFile(path.join(import.meta.dir, '..', 'package.json'), 'utf8'));
    expect(pkg.productName).toBe('MeshSlice');
    const pack = await fs.readFile(path.join(import.meta.dir, '..', 'scripts', 'package.ts'), 'utf8');
    expect(pack).toContain("productName: 'MeshSlice'");
  });

  test('saving a printer with the key field empty removes a saved key the working keychain cannot open', async () => {
    const file = await tempSecretFile();
    const open = fakeCodec();
    const wrongKey: SecretCodec = { ...open, decrypt: () => null };
    await savePrinterSecret(file, open, 'p1', { apiKey: 'old' });
    expect(await loadSecrets(file, wrongKey)).toEqual({ p1: { unreadable: true } });
    // A Moonraker printer needs no key: saving it with nothing typed drops the stale entry.
    expect((await savePrinterSecret(file, wrongKey, 'p1', {})).ok).toBe(true);
    expect(await loadSecrets(file, open)).toEqual({});
    // Clearing the key field does the same.
    await savePrinterSecret(file, open, 'p2', { apiKey: 'old' });
    expect((await savePrinterSecret(file, wrongKey, 'p2', { apiKey: '' })).ok).toBe(true);
    expect(await loadSecrets(file, open)).toEqual({});
    // A locked keychain keeps the saved key and says so.
    await savePrinterSecret(file, open, 'p3', { apiKey: 'kept' });
    const locked: SecretCodec = { ...open, available: () => false, decrypt: () => null };
    const res = await savePrinterSecret(file, locked, 'p3', { apiKey: '' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('keychain');
    expect(await savePrinterSecret(file, locked, 'p3', {})).toEqual({ ok: true });
    expect(await loadSecrets(file, open)).toEqual({ p3: { apiKey: 'kept' } });
  });

  test('a damaged file or bad entry is ignored without a crash', async () => {
    const file = await tempSecretFile();
    await fs.writeFile(file, 'not json');
    expect(await loadSecrets(file, fakeCodec())).toEqual({});
    await fs.writeFile(
      file,
      JSON.stringify({ p1: { data: 'enc:!!!' }, p2: { data: 5 }, p3: { data: `enc:${Buffer.from('not json').toString('base64')}` } }),
    );
    expect(await loadSecrets(file, fakeCodec())).toEqual({ p1: { unreadable: true }, p3: { unreadable: true } });
  });
});

describe('top bar and tray printer summary', () => {
  const printer: PrinterConfig = { id: 'p1', name: 'Shop', kind: 'octoprint', url: 'http://octo.local', apiKey: '' };
  const status = (state: PrinterStatus['state'], progress = 0): PrinterStatus => ({
    state,
    stateText: '',
    fileName: 'part.gcode',
    progress,
    layer: null,
    layers: null,
    nozzleTemp: null,
    nozzleTarget: null,
    bedTemp: null,
    bedTarget: null,
    timeElapsed: null,
    timeRemaining: null,
  });

  test('no printer gives an empty off state', () => {
    expect(trayStatusOf(undefined, null, false)).toEqual({ printerName: '', text: '', watching: false, tone: 'off' });
    expect(printStatusDetail(undefined, null, false)).toBe('');
  });

  test('printing, paused, ready, offline and error have short text and tone', () => {
    expect(trayStatusOf(printer, status('printing', 42.6), true)).toEqual({
      printerName: 'Shop',
      text: '43%',
      watching: true,
      tone: 'busy',
    });
    expect(trayStatusOf(printer, status('paused', 42), true)).toMatchObject({ text: 'Paused 42%', tone: 'warn' });
    expect(trayStatusOf(printer, status('idle'), true)).toMatchObject({ text: 'Ready', tone: 'ok' });
    expect(trayStatusOf(printer, status('offline'), true)).toMatchObject({ text: 'Offline, retrying', tone: 'warn' });
    expect(trayStatusOf(printer, status('offline'), false)).toMatchObject({ text: 'Offline', watching: false });
    expect(trayStatusOf(printer, status('error'), true)).toMatchObject({ text: 'Error', tone: 'warn' });
    expect(trayStatusOf(printer, null, true)).toMatchObject({ text: 'Connecting…', tone: 'off' });
  });

  test('the tooltip names the printer and the job', () => {
    const text = printStatusDetail(printer, status('printing', 40), true);
    expect(text).toContain('Shop');
    expect(text).toContain('part.gcode');
    expect(text).toContain('40%');
    expect(text).toContain('background');
    expect(printStatusDetail(printer, status('offline'), true)).toContain('retrying');
  });
});
