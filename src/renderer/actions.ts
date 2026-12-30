// Actions that start from more than one place in the window.
import { useStore } from './store';

/** Open the model file dialog, then import the files the user picked. Shared by the Import buttons and the File menu. */
export async function pickAndImportModels(): Promise<void> {
  const files = await window.api.openModels();
  if (files.length) void useStore.getState().importFiles(files);
}
