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
      const template = buildMenuTemplate({
        appName: 'MeshSlice',
        isMac,
        onAction: (action) => actions.push(action),
      });

      // The standard menus stay, so copy, paste, zoom and window shortcuts still work.
      expect(template.some((m) => m.role === 'editMenu')).toBe(true);
      expect(template.some((m) => m.role === 'viewMenu')).toBe(true);
      expect(template.some((m) => m.role === 'windowMenu')).toBe(true);

      const help = template.find((m) => m.label === 'Help');
      expect(help).toBeDefined();
      const items = submenuOf(help!);
      expect(items.map((i) => i.label)).toEqual(['About MeshSlice', 'Check for Updates…']);
      for (const item of items) (item.click as () => void)();
      expect(actions).toEqual(['about', 'check-updates']);

      // The app menu on macOS also shows About MeshSlice.
      const appMenu = template.find((m) => m.label === 'MeshSlice');
      if (isMac) {
        expect(appMenu).toBeDefined();
        expect(submenuOf(appMenu!).some((i) => i.label === 'About MeshSlice')).toBe(true);
      } else {
        expect(appMenu).toBeUndefined();
        expect(template.find((m) => m.label === 'File')).toBeDefined();
      }
    });
  }
});
