import { describe, expect, test } from 'bun:test';
import { hasEmergencyStop, possiblyBusyPrinters } from '../src/renderer/print-status';
import { settingMatches } from '../src/renderer/settings-search';
import { SHORTCUTS } from '../src/renderer/shortcut-list';
import { isTheme, themeColors } from '../src/renderer/theme';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';

describe('settings search', () => {
  test('finds a setting by its name, its group and other words for it', () => {
    expect(settingMatches('layer h', 'Layer height', 'Quality')).toBe(true);
    expect(settingMatches('perimeters', 'Wall loops', 'Strength')).toBe(true);
    expect(settingMatches('support density', 'Support density', 'Support and adhesion')).toBe(true);
    expect(settingMatches('infill density', 'Support density', 'Support and adhesion')).toBe(false);
  });
  test('a switch answers to the settings it shows', () => {
    expect(settingMatches('scarf length', 'Scarf seam', 'Strength')).toBe(true);
  });
  test('an empty search shows everything, and a strange word nothing', () => {
    expect(settingMatches('  ', 'Fan', 'Cooling')).toBe(true);
    expect(settingMatches('zzz', 'Fan', 'Cooling')).toBe(false);
  });
});

describe('emergency stop', () => {
  const printer = (id: string, kind: PrinterConfig['kind']): PrinterConfig => ({ id, name: id, kind, url: 'http://x', apiKey: '' });
  const status = (state: PrinterStatus['state'], busy = false) => ({ state, busy }) as PrinterStatus;
  const printers = [
    printer('a', 'octoprint'),
    printer('b', 'moonraker'),
    printer('c', 'bambu'),
    printer('d', 'prusalink'),
    printer('e', 'octoprint'),
  ];

  test('every printer that works now is on the list, watched or not', () => {
    const busy = possiblyBusyPrinters({
      printers,
      printHistory: [],
      seenBusy: {},
      clearing: {},
      printerStatuses: {
        a: status('printing'),
        b: status('paused'),
        c: status('idle'),
        d: status('idle', true),
        e: status('offline', true),
      },
    });
    expect(busy.map((p) => p.id)).toEqual(['a', 'b', 'd']);
  });
  test('only OctoPrint and Klipper printers take one over the network', () => {
    expect(printers.filter(hasEmergencyStop).map((p) => p.id)).toEqual(['a', 'b', 'e']);
  });
});

describe('theme', () => {
  test('follows the computer only when asked to', () => {
    expect(themeColors('system', true)).toBe('light');
    expect(themeColors('system', false)).toBe('dark');
    expect(themeColors('dark', true)).toBe('dark');
    expect(isTheme('purple')).toBe(false);
  });
});

test('no key is listed twice', () => {
  const keys = SHORTCUTS.flatMap((g) => g.keys.map(([k]) => k));
  expect(new Set(keys).size).toBe(keys.length);
});
