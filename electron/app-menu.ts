// Title bar menu: standard menus plus Help > About MeshSlice and Check for Updates…
import type { MenuItemConstructorOptions } from 'electron';
import type { MenuAction } from '../src/shared/api';

/** Menu bar template: the app menu on macOS, the window menu bar elsewhere, and the Help menu. */
export function buildMenuTemplate(opts: {
  appName: string;
  isMac: boolean;
  onAction: (action: MenuAction) => void;
}): MenuItemConstructorOptions[] {
  const { appName, isMac, onAction } = opts;
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: appName,
          submenu: [
            { label: 'About MeshSlice', click: () => onAction('about') },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
    : [];
  const fileMenu: MenuItemConstructorOptions[] = isMac
    ? []
    : [{ label: 'File', submenu: [{ role: 'quit' }] }];
  return [
    ...appMenu,
    ...fileMenu,
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'About MeshSlice', click: () => onAction('about') },
        { label: 'Check for Updates…', click: () => onAction('check-updates') },
      ],
    },
  ];
}
