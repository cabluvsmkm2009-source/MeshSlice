import { describe, expect, test } from 'bun:test';
import type { MenuItemConstructorOptions } from 'electron';
import { buildMenuTemplate } from '../electron/app-menu';

function submenuOf(item: MenuItemConstructorOptions): MenuItemConstructorOptions[] {
  return (item.submenu ?? []) as MenuItemConstructorOptions[];
}

describe('title bar Help menu', () => {
  for (const isMac of [true, false]) {
    test(`Help has About MeshSlice and Check for Updates (isMac=${isMac})`, () => {
      const actions: string[] = [];
      let logShown = 0;
      const template = buildMenuTemplate({
        appName: 'MeshSlice Studio',
        isMac,
        onAction: (action) => actions.push(action),
        onShowLog: () => logShown++,
      });

      // The standard menus stay, so copy, paste, zoom and window shortcuts still work.
      expect(template.some((m) => m.role === 'editMenu')).toBe(true);
      expect(template.some((m) => m.role === 'viewMenu')).toBe(true);
      expect(template.some((m) => m.role === 'windowMenu')).toBe(true);

      const help = template.find((m) => m.label === 'Help');
      expect(help).toBeDefined();
      const items = submenuOf(help!);
      expect(items.map((i) => i.label)).toEqual(['Keyboard Shortcuts', 'About MeshSlice Studio', 'Check for Updates…', 'Show Problem Log']);
      for (const item of items) (item.click as () => void)();
      expect(actions).toEqual(['shortcuts', 'about', 'check-updates']);
      expect(logShown).toBe(1);

      // The app menu on macOS also shows About MeshSlice.
      const appMenu = template.find((m) => m.label === 'MeshSlice Studio');
      if (isMac) {
        expect(appMenu).toBeDefined();
        expect(submenuOf(appMenu!).some((i) => i.label === 'About MeshSlice Studio')).toBe(true);
      } else {
        expect(appMenu).toBeUndefined();
      }
    });
  }
});

describe('title bar File menu', () => {
  for (const isMac of [true, false]) {
    test(`File has Import, Open, Save and an Export submenu (isMac=${isMac})`, () => {
      const actions: string[] = [];
      const template = buildMenuTemplate({
        appName: 'MeshSlice Studio',
        isMac,
        onAction: (action) => actions.push(action),
        onShowLog: () => undefined,
      });

      // File comes after the app menu on macOS, else first.
      const file = template.find((m) => m.label === 'File');
      expect(file).toBeDefined();
      expect(template[isMac ? 1 : 0]).toBe(file!);
      const items = submenuOf(file!);
      const labels = items.filter((i) => i.type !== 'separator').map((i) => i.label ?? i.role);
      expect(labels).toEqual(
        isMac
          ? ['Import model…', 'Open project…', 'Open G-code…', 'Save project…', 'Export']
          : ['Import model…', 'Open project…', 'Open G-code…', 'Save project…', 'Export', 'Preferences…', 'quit'],
      );
      const exp = items.find((i) => i.label === 'Export');
      expect(exp).toBeDefined();
      const exportItems = submenuOf(exp!);
      expect(exportItems.map((i) => i.label)).toEqual([
        'STL',
        '3MF',
        'OBJ',
        'STEP (B-rep)',
        'Selected as files…',
        'G-code',
        'G-code of all plates…',
      ]);
      (items.find((i) => i.label === 'Import model…')!.click as () => void)();
      (items.find((i) => i.label === 'Open project…')!.click as () => void)();
      (items.find((i) => i.label === 'Open G-code…')!.click as () => void)();
      (items.find((i) => i.label === 'Save project…')!.click as () => void)();
      for (const item of exportItems) (item.click as () => void)();
      expect(actions).toEqual([
        'import',
        'open-project',
        'open-gcode',
        'save-project',
        'export-stl',
        'export-3mf',
        'export-obj',
        'export-step',
        'export-selected',
        'export-gcode',
        'export-all-plates',
      ]);
    });
  }
});
