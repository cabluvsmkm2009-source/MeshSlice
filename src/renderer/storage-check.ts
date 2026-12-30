// Tell the person when their settings are not kept. Another copy of the app, such as an older version hidden
// in the tray, can have the storage locked. Chromium then keeps the settings in memory and reports no error.
import { ask } from './ask';

const KEY = 'meshslice-storage-check';

/** Put a new text in the page storage and look for it on the disk. Asked twice, because one miss can be chance. */
async function storageIsLost(): Promise<boolean> {
  if (typeof window.api?.storageReachesDisk !== 'function') return false;
  for (let i = 0; i < 2; i++) {
    const text = `check${crypto.randomUUID().replaceAll('-', '')}`;
    try {
      localStorage.setItem(KEY, text);
      if (await window.api.storageReachesDisk(text)) return false;
    } catch {
      // A full storage has its own message.
      return false;
    }
  }
  return true;
}

export async function warnIfStorageIsLost(): Promise<void> {
  if (!(await storageIsLost())) return;
  await ask({
    title: 'Your settings are not being saved',
    text:
      'Another copy of MeshSlice Studio is probably still open and holds your settings. What you set up in this window is lost when you close it. ' +
      'To fix it, save your project and close this window. Then look for the MeshSlice Studio icons by the clock (on a Mac, in the menu bar), ' +
      'right-click each one and choose Quit MeshSlice Studio. After that, open the app again.',
    action: 'OK',
    info: true,
  });
}
