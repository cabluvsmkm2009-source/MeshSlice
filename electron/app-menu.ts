// Title bar menu: File (import, open and save project, export), standard menus, and Help > About MeshSlice Studio and Check for Updates…
import type { MenuItemConstructorOptions } from 'electron';
import type { MenuAction } from '../src/shared/api';

/** Menu bar template: the app menu on macOS, the File menu, the standard menus and the Help menu. */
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
            { label: 'About MeshSlice Studio', click: () => onAction('about') },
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
  const fileMenu: MenuItemConstructorOptions = {
    label: 'File',
    submenu: [
      { label: 'Import model…', click: () => onAction('import') },
      { label: 'Open project…', click: () => onAction('open-project') },
      { label: 'Open G-code…', click: () => onAction('open-gcode') },
      { label: 'Save project…', click: () => onAction('save-project') },
      { type: 'separator' },
      {
        label: 'Export',
        submenu: [
          { label: 'STL', click: () => onAction('export-stl') },
          { label: '3MF', click: () => onAction('export-3mf') },
          { label: 'OBJ', click: () => onAction('export-obj') },
          { label: 'STEP (B-rep)', click: () => onAction('export-step') },
          { label: 'Selected as files…', click: () => onAction('export-selected') },
          { label: 'G-code', click: () => onAction('export-gcode') },
        ],
      },
      // Quit lives in the app menu on macOS; elsewhere it stays at the end of File.
      ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
    ],
  };
  return [
    ...appMenu,
    fileMenu,
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'About MeshSlice Studio', click: () => onAction('about') },
        { label: 'Check for Updates…', click: () => onAction('check-updates') },
      ],
    },
  ];
}
