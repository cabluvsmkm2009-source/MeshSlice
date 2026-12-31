import { afterEach, describe, expect, test } from 'bun:test';
import { applyTheme, isTheme, themeColors } from '../src/renderer/theme';

const g = globalThis as unknown as Record<string, unknown>;
let savedWindow: PropertyDescriptor | undefined;
let savedDocument: PropertyDescriptor | undefined;

function installWindow(matches: () => boolean) {
  savedWindow = Object.getOwnPropertyDescriptor(g, 'window');
  savedDocument = Object.getOwnPropertyDescriptor(g, 'document');
  const listeners: { type: string; fn: () => void }[] = [];
  const removed: { type: string; fn: () => void }[] = [];
  const query = {
    get matches() {
      return matches();
    },
    addEventListener(type: string, fn: () => void) {
      listeners.push({ type, fn });
    },
    removeEventListener(type: string, fn: () => void) {
      removed.push({ type, fn });
    },
  };
  const dataset: Record<string, string> = {};
  Object.defineProperty(g, 'window', { value: { matchMedia: () => query }, configurable: true, writable: true });
  Object.defineProperty(g, 'document', { value: { documentElement: { dataset } }, configurable: true, writable: true });
  return {
    dataset,
    listeners,
    removed,
    change() {
      for (const l of listeners) if (l.type === 'change') l.fn();
    },
  };
}

afterEach(() => {
  if (savedWindow) Object.defineProperty(g, 'window', savedWindow);
  else delete g.window;
  if (savedDocument) Object.defineProperty(g, 'document', savedDocument);
  else delete g.document;
  savedWindow = undefined;
  savedDocument = undefined;
});

describe('theme helpers', () => {
  test('isTheme accepts only the three theme names', () => {
    expect(isTheme('dark')).toBe(true);
    expect(isTheme('light')).toBe(true);
    expect(isTheme('system')).toBe(true);
    expect(isTheme('blue')).toBe(false);
    expect(isTheme(null)).toBe(false);
  });

  test('themeColors follows the system only for system', () => {
    expect(themeColors('system', true)).toBe('light');
    expect(themeColors('system', false)).toBe('dark');
    expect(themeColors('dark', true)).toBe('dark');
    expect(themeColors('light', false)).toBe('light');
  });

  test('applyTheme sets the dataset, reacts to system changes and cleans up', () => {
    let matches = true;
    const fixture = installWindow(() => matches);
    const seen: string[] = [];
    const stop = applyTheme('system', (colors) => seen.push(colors));
    expect(fixture.dataset.theme).toBe('light');
    expect(seen).toEqual(['light']);
    expect(fixture.listeners.filter((l) => l.type === 'change')).toHaveLength(1);

    matches = false;
    fixture.change();
    expect(fixture.dataset.theme).toBe('dark');
    expect(seen).toEqual(['light', 'dark']);

    stop();
    expect(fixture.removed.filter((l) => l.type === 'change')).toHaveLength(1);
    expect(fixture.removed[0].fn).toBe(fixture.listeners[0].fn);
  });
});
