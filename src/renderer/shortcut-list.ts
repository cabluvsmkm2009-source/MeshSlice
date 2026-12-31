// Every keyboard shortcut of the main window, for the Shortcuts window and the button hints.

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** A key with Ctrl, or Cmd on a Mac. */
export const withMod = (key: string): string => (IS_MAC ? `⌘ ${key}` : `Ctrl+${key}`);

export interface ShortcutGroup {
  title: string;
  keys: [keys: string, does: string][];
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: 'Files',
    keys: [
      [withMod('I'), 'Import models'],
      [withMod('O'), 'Open a project'],
      [withMod('S'), 'Save the project'],
    ],
  },
  {
    title: 'Slice and print',
    keys: [
      [withMod('Enter'), 'Slice the plate'],
      ['P', 'Switch between Model and Preview'],
      [withMod('P'), 'Open the Print window'],
      [withMod('Shift+P'), 'Open the Farm window'],
      ['Space', 'Play or pause the print simulation'],
    ],
  },
  {
    title: 'Models',
    keys: [
      ['M', 'Move'],
      ['R', 'Rotate'],
      ['S', 'Scale'],
      [withMod('A'), 'Select all models'],
      [withMod('D'), 'Copy the selected models'],
      ['Delete', 'Remove the selected models'],
      ['F', 'Show the selected model in full view'],
      ['Home', 'Reset the view'],
      ['Esc', 'Close the open tool, or cancel slicing'],
    ],
  },
  {
    title: 'View',
    keys: [
      ['Arrow keys', 'Turn the view'],
      ['Shift+arrow keys', 'Move the view'],
      ['+, -', 'Zoom the view in and out'],
    ],
  },
  {
    title: 'Window',
    keys: [
      [withMod('Z'), 'Undo'],
      [withMod('Shift+Z'), 'Redo'],
      [withMod('F'), 'Search the slicer settings'],
      [withMod(','), 'Open the preferences'],
      ['?', 'Show this list'],
    ],
  },
];
