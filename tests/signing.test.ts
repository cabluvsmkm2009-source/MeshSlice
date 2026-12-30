import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { macSigning, signingOrder } from '../scripts/sign-mac';
import { azureSigning, jsignArgs } from '../scripts/sign-windows';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('macOS signing', () => {
  test('is off by default and refuses half a setup', () => {
    expect(macSigning({})).toBeNull();
    expect(() => macSigning({ MESHSLICE_MAC_IDENTITY: 'Developer ID Application: A' })).toThrow('both');
    expect(() => macSigning({ MESHSLICE_MAC_NOTARY_PROFILE: 'p' })).toThrow('both');
    expect(macSigning({ MESHSLICE_MAC_IDENTITY: 'A', MESHSLICE_MAC_NOTARY_PROFILE: 'p' })).toEqual({ identity: 'A', profile: 'p' });
  });

  test.skipIf(process.platform === 'win32')(
    'signs inner programs before the bundles around them, and skips links and plain files',
    async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-sign-'));
      dirs.push(dir);
      const app = path.join(dir, 'X.app');
      const code = Buffer.from('cffaedfe00000000', 'hex');
      const files: [string, Buffer | string][] = [
        ['Contents/MacOS/X', code],
        ['Contents/Resources/app/main.cjs', 'js'],
        ['Contents/Frameworks/F.framework/Versions/A/F', code],
        ['Contents/Frameworks/F.framework/Versions/A/Helpers/crash', code],
        ['Contents/Frameworks/H.app/Contents/MacOS/H', code],
      ];
      for (const [name, data] of files) {
        await fs.mkdir(path.dirname(path.join(app, name)), { recursive: true });
        await fs.writeFile(path.join(app, name), data);
      }
      await fs.symlink('A', path.join(app, 'Contents/Frameworks/F.framework/Versions/Current'));
      const order = signingOrder(app).map((p) => path.relative(app, p));
      const at = (name: string) => order.indexOf(name);
      expect(order).toHaveLength(7);
      expect(order.at(-1)).toBe('');
      expect(at('Contents/Frameworks/F.framework/Versions/A/Helpers/crash')).toBeLessThan(at('Contents/Frameworks/F.framework'));
      expect(at('Contents/Frameworks/H.app/Contents/MacOS/H')).toBeLessThan(at('Contents/Frameworks/H.app'));
      expect(order.some((p) => p.includes('Current') || p.endsWith('.cjs'))).toBe(false);
    },
  );
});

describe('Windows signing with Azure', () => {
  const env = {
    MESHSLICE_AZURE_SIGN_ENDPOINT: 'https://eus.codesigning.azure.net/',
    MESHSLICE_AZURE_SIGN_ACCOUNT: 'acct',
    MESHSLICE_AZURE_SIGN_PROFILE: 'prof',
  };

  test('is off by default and refuses a partial setup', () => {
    expect(azureSigning({})).toBeNull();
    expect(() => azureSigning({ ...env, MESHSLICE_AZURE_SIGN_PROFILE: '' })).toThrow('together');
  });

  test('passes the account and profile, and never the token itself', () => {
    const azure = azureSigning(env)!;
    expect(azure.endpoint).toBe('eus.codesigning.azure.net');
    const args = jsignArgs(azure, 'app.exe');
    expect(args[args.indexOf('--alias') + 1]).toBe('acct/prof');
    expect(args[args.indexOf('--storepass') + 1]).toMatch(/^env:/);
    expect(args.at(-1)).toBe('app.exe');
  });
});
