// Actions that start from more than one place in the window.
import type { GizmoMode } from './store-types';
import { useStore } from './store';

/** Open the model file dialog, then import the files the user picked. Shared by the Import buttons and the File menu. */
export async function pickAndImportModels(): Promise<void> {
  const files = await window.api.openModels();
  if (files.length) void useStore.getState().importFiles(files);
}

/** The kinds of model file the importer reads. */
const MODEL_EXTS = ['stl', 'obj', '3mf', 'step', 'stp', 'scad', 'svg'];

/** Import the files the user dropped on the window. */
export async function importDropped(dropped: File[]): Promise<void> {
  const st = useStore.getState();
  const extOf = (f: File) => (f.name.includes('.') ? (f.name.split('.').pop() ?? '').toLowerCase() : '');
  const models = dropped.filter((f) => MODEL_EXTS.includes(extOf(f)));
  const others = dropped.filter((f) => !models.includes(f));
  if (st.busy) {
    st.setNotice({ kind: 'error', text: 'MeshSlice Studio is working. Drop the files again when it is done.' });
    return;
  }
  if (st.cadDraft) {
    st.setNotice({ kind: 'error', text: 'Finish or cancel the sketch first, then drop the files again.' });
    return;
  }
  const skipped = others.length
    ? `Not a model file: ${others.map((f) => f.name).join(', ')}. You can drop STL, OBJ, 3MF, STEP, OpenSCAD and SVG files. Open projects and G-code from the File menu.`
    : '';
  if (models.length === 0) {
    if (skipped) st.setNotice({ kind: 'error', text: skipped });
    return;
  }
  try {
    const files = await Promise.all(
      models.map(async (f) => ({
        name: f.name,
        ext: extOf(f),
        data: new Uint8Array(await f.arrayBuffer()),
        path: window.api.pathOfFile?.(f) || undefined,
      })),
    );
    await useStore.getState().importFiles(files);
  } catch (err) {
    st.setNotice({ kind: 'error', text: `The files could not be read: ${err instanceof Error ? err.message : String(err)}` });
    return;
  }
  // Keep a message of the import itself: it says more.
  if (skipped && useStore.getState().notice?.kind !== 'error') useStore.getState().setNotice({ kind: 'error', text: skipped });
}

/** Pick Move, Rotate or Scale. A tool that hides the handles closes first. */
export function pickGizmoMode(mode: GizmoMode): void {
  const st = useStore.getState();
  const kind = st.tool?.kind;
  // The cut plane can turn, but it cannot scale.
  if (kind === 'cut' && mode === 'scale') return;
  if (kind && kind !== 'cut' && kind !== 'boolean' && kind !== 'blocker') st.cancelTool();
  st.setGizmoMode(mode);
}
