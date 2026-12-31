import { describe, expect, test } from 'bun:test';
import { safeBambuConnectUrl, safeExternalUrl } from '../electron/external-links';

describe('external links', () => {
  test('only known https hosts open', () => {
    expect(safeExternalUrl('https://github.com/TheSpaghettiDetective/obico-server')).toContain('github.com');
    expect(safeExternalUrl('https://tailscale.com/download')).toContain('tailscale.com');
    expect(safeExternalUrl('https://github.com@evil.example/')).toBeNull();
    expect(safeExternalUrl('https://evil.example/github.com')).toBeNull();
    expect(safeExternalUrl('http://github.com/')).toBeNull();
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
  });

  test('Bambu Connect gets only a valid 3MF import address', () => {
    expect(safeBambuConnectUrl('bambu-connect://import-file?path=%2Ftmp%2Fcube.gcode.3mf&name=cube&version=1.0.0')).not.toBeNull();
    expect(safeBambuConnectUrl('bambu-connect://other?path=x.gcode.3mf&name=x')).toBeNull();
    expect(safeBambuConnectUrl('bambu-connect://import-file?path=%2Ftmp%2Fcube.exe&name=cube')).toBeNull();
    expect(safeBambuConnectUrl('file:///etc/passwd')).toBeNull();
  });
});
