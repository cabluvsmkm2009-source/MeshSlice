// Answers the window about files: open and save dialogs, projects, the recovery copy, fonts and the print library.
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  Export3mfRequest,
  FontFile,
  ExportFile,
  OpenedFile,
  OpenedProject,
  LibraryListResult,
  LibraryReadResult,
  LibrarySaveResult,
  PrintOutcomeInput,
  PrintOutcomeListResult,
  PrintOutcomeSaveResult,
  SaveFilesResult,
} from '../src/shared/api';
import { deleteFont, readFont, saveFont } from './fonts';
import { deleteLibraryFile, listLibrary, readLibraryFile, saveLibraryFile } from './library';
import { decodeProjectFile, encodeProjectFile } from '../src/shared/projectCodec';
import { buildPlate3mf } from './three-mf';
import { writeFileSafe } from './safe-write';
import { textReachesDisk } from './page-storage';
import { clearRecovery, keepFailedRecovery, readRecovery, recoveryPath, saveRecovery } from './recovery';
import { isKnownProject, rememberProject } from './project-paths';
import { deleteOutcome, listOutcomes, saveOutcome } from './outcomes';
import { forgetSentJob, rememberSentJob, sentJobs } from './sent-jobs';

// Electron opens file dialogs in Downloads unless told otherwise, so remember the last folder used.
let lastOpenDir: string | undefined;

async function showOpen(win: BrowserWindow | null, options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  const opts = { defaultPath: lastOpenDir, ...options };
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (!res.canceled && res.filePaths.length > 0) lastOpenDir = path.dirname(res.filePaths[0]);
  return res;
}

async function readOpenedFiles(paths: string[]): Promise<OpenedFile[]> {
  const files: OpenedFile[] = [];
  for (const p of paths) {
    const buf = await fs.readFile(p);
    files.push({
      name: path.basename(p),
      ext: path.extname(p).slice(1).toLowerCase(),
      data: new Uint8Array(buf),
      path: p,
    });
  }
  return files;
}

/** What the main process keeps about unsaved work. */
export interface UnsavedWork {
  setDirty: (dirty: boolean) => void;
}

function registerDialogs(): void {
  // ---- File open/save dialogs ----

  ipcMain.handle('dialog:openModels', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import models or SVG',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '3D models and SVG', extensions: ['stl', 'obj', '3mf', 'step', 'stp', 'scad', 'svg'] },
        { name: 'STL', extensions: ['stl'] },
        { name: 'OBJ', extensions: ['obj'] },
        { name: '3MF', extensions: ['3mf'] },
        { name: 'STEP', extensions: ['step', 'stp'] },
        { name: 'OpenSCAD', extensions: ['scad'] },
        { name: 'SVG logo', extensions: ['svg'] },
      ],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openGcode', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open G-code',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'G-code', extensions: ['gcode', 'gco', 'g'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openSvg', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import SVG logo',
      properties: ['openFile'],
      filters: [{ name: 'SVG logo', extensions: ['svg'] }],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openScad', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open OpenSCAD file',
      properties: ['openFile'],
      filters: [{ name: 'OpenSCAD', extensions: ['scad'] }],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:saveGcode', async (_e, defaultName: string, content: string): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export G-code',
      defaultPath: defaultName.endsWith('.gcode') ? defaultName : `${defaultName}.gcode`,
      filters: [{ name: 'G-code', extensions: ['gcode'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFileSafe(res.filePath, content);
    return res.filePath;
  });

  ipcMain.handle(
    'dialog:saveBinary',
    async (_e, defaultName: string, data: Uint8Array | string, kind: 'stl' | 'obj' | 'step' | 'svg' | 'zip'): Promise<string | null> => {
      const win = BrowserWindow.getFocusedWindow();
      const ext = kind === 'step' ? 'step' : kind;
      const label =
        ext === 'obj' ? 'OBJ' : ext === 'stl' ? 'STL' : ext === 'step' ? 'STEP' : ext === 'svg' ? 'SVG drawing' : 'Resin job ZIP';
      const base = String(defaultName || `plate.${ext}`).replace(/\.(stl|obj|step|stp|svg|nc|gcode|zip)$/i, '') || 'plate';
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        title: `Export ${label}`,
        defaultPath: `${base}.${ext}`,
        filters: [{ name: label, extensions: [ext] }],
      });
      if (res.canceled || !res.filePath) return null;
      await writeFileSafe(res.filePath, typeof data === 'string' ? data : Buffer.from(data));
      return res.filePath;
    },
  );

  ipcMain.handle('export:3mf', async (_e, defaultName: string, req: Export3mfRequest): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = String(defaultName || 'plate.3mf').replace(/\.3mf$/i, '') || 'plate';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export 3MF',
      defaultPath: `${base}.3mf`,
      filters: [{ name: '3MF', extensions: ['3mf'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const objects = (req?.objects ?? []).map((o) => ({
      name: String(o.name || 'Object'),
      stl: o.stl,
      settings: o.settings,
      ...(typeof o.color === 'string' ? { color: o.color } : {}),
      ...(Array.isArray(o.paint) ? { paint: o.paint } : {}),
      ...(Array.isArray(o.supportPaint) ? { supportPaint: o.supportPaint } : {}),
    }));
    if (objects.length === 0) throw new Error('There is nothing to export.');
    // OrcaSlicer reads Metadata/model_settings.config; PrusaSlicer reads Slic3r_PE_model.config.
    const engine = req?.settings?.engine === 'orca' ? 'orca' : 'prusaslicer';
    const buf = buildPlate3mf({ engine, objects, blockers: [], settings: req.settings });
    await writeFileSafe(res.filePath, buf);
    return res.filePath;
  });

  ipcMain.handle('dialog:saveFiles', async (_e, _defaultName: string, files: ExportFile[]): Promise<SaveFilesResult | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Choose a folder for the exported files',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const folder = res.filePaths[0];
    let count = 0;
    for (const f of files ?? []) {
      const raw =
        path
          .basename(String(f.name || 'model.stl'))
          .replace(/[\\/:*?"<>|]+/g, '_')
          .trim() || 'model.stl';
      const ext = /\.(stl|gcode|zip)$/i.exec(raw)?.[0] ?? '';
      const name = ext ? raw : `${raw}.stl`;
      const stem = name.slice(0, name.length - (ext || '.stl').length);
      let target = path.join(folder, name);
      let n = 2;
      for (;;) {
        try {
          await fs.access(target);
          target = path.join(folder, `${stem}-${n}${ext || '.stl'}`);
          n++;
        } catch {
          break;
        }
      }
      await writeFileSafe(target, Buffer.from(f.data));
      count++;
    }
    return { folder, count };
  });

  ipcMain.handle('project:save', async (_e, defaultName: string, content: string | Uint8Array): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = defaultName.replace(/\.(meshslice|json)$/i, '') || 'project';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Save project',
      defaultPath: `${base}.meshslice`,
      filters: [{ name: 'MeshSlice Studio project', extensions: ['meshslice'] }],
    });
    if (res.canceled || !res.filePath) return null;
    // Gzip compression keeps large projects with base64 meshes smaller on disk.
    await writeFileSafe(res.filePath, Buffer.from(encodeProjectFile(content)));
    await rememberProject(app.getPath('userData'), res.filePath);
    return res.filePath;
  });

  ipcMain.handle('project:open', async (): Promise<OpenedProject | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open project',
      properties: ['openFile'],
      filters: [{ name: 'MeshSlice Studio project', extensions: ['meshslice', 'json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const file = res.filePaths[0];
    let content: string;
    try {
      content = decodeProjectFile(new Uint8Array(await fs.readFile(file)));
    } catch {
      throw new Error('The project file could not be read. It is not valid MeshSlice project data.');
    }
    await rememberProject(app.getPath('userData'), file);
    return { name: path.basename(file), path: file, content };
  });

  ipcMain.handle('project:openPath', async (_e, filePath: string): Promise<OpenedProject> => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('No project path was given.');
    if (!(await isKnownProject(app.getPath('userData'), filePath))) {
      throw new Error(
        'MeshSlice Studio opens recent projects only after you pick them once in the Open dialog. Use Open to find the file.',
      );
    }
    let content: string;
    try {
      content = decodeProjectFile(new Uint8Array(await fs.readFile(filePath)));
    } catch {
      throw new Error('The project file could not be read. It is not valid MeshSlice project data.');
    }
    return { name: path.basename(filePath), path: filePath, content };
  });

  ipcMain.handle('settings:import', async (): Promise<OpenedProject | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import slicer profile',
      properties: ['openFile'],
      filters: [{ name: 'Slicer profile', extensions: ['ini', 'json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const file = res.filePaths[0];
    const content = await fs.readFile(file, 'utf8');
    return { name: path.basename(file), path: file, content };
  });

  ipcMain.handle('settings:export', async (_e, defaultName: string, content: string): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = String(defaultName || 'meshslice-settings').replace(/\.json$/i, '') || 'meshslice-settings';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export settings',
      defaultPath: `${base}.json`,
      filters: [{ name: 'Slicer settings', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFileSafe(res.filePath, content);
    return res.filePath;
  });
}

export function registerFileIpc(unsaved: UnsavedWork): void {
  registerDialogs();

  // ---- Unsaved changes ----

  ipcMain.on('app:dirty', (_e, value: boolean) => {
    unsaved.setDirty(Boolean(value));
    // Saved work or a newly opened project: no recovery copy is needed.
    if (!value) void clearRecovery(app.getPath('userData'));
  });

  // The page keeps the queue, history and settings in its storage, and Chromium writes that to disk
  // only now and then. Write it at once, so a crash does not lose a queued job or a running print.
  ipcMain.on('app:stored', () => session.defaultSession.flushStorageData());
  ipcMain.handle(
    'app:storageReachesDisk',
    async (_e, text: unknown): Promise<boolean> =>
      textReachesDisk(path.join(app.getPath('userData'), 'Local Storage'), String(text ?? ''), () =>
        session.defaultSession.flushStorageData(),
      ),
  );

  ipcMain.handle('queue:sent', async (): Promise<string[]> => sentJobs(app.getPath('userData')));
  ipcMain.handle('queue:sending', async (_e, id: unknown): Promise<void> => rememberSentJob(app.getPath('userData'), id));
  ipcMain.handle('queue:notSent', async (_e, id: unknown): Promise<void> => forgetSentJob(app.getPath('userData'), id));

  // ---- Recovery copy of unsaved work ----

  ipcMain.handle(
    'recovery:save',
    async (_e, content: string | Uint8Array): Promise<boolean> => saveRecovery(app.getPath('userData'), content),
  );

  ipcMain.handle('recovery:peek', async (): Promise<OpenedProject | null> => {
    const dir = app.getPath('userData');
    const content = await readRecovery(dir);
    if (content === null) return null;
    return { name: 'recovery.meshslice', path: recoveryPath(dir), content };
  });

  ipcMain.handle('recovery:keepFailed', async (): Promise<string> => keepFailedRecovery(app.getPath('userData')));
  ipcMain.handle('recovery:clear', async (): Promise<void> => clearRecovery(app.getPath('userData')));

  // ---- Fonts for the Text tool ----

  ipcMain.handle('font:open', async (): Promise<FontFile | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Add font',
      properties: ['openFile'],
      filters: [
        { name: 'Fonts', extensions: ['ttf', 'otf', 'woff'] },
        { name: 'TrueType font', extensions: ['ttf'] },
        { name: 'OpenType font', extensions: ['otf'] },
        { name: 'WOFF web font', extensions: ['woff'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const p = res.filePaths[0];
    const data = await fs.readFile(p);
    return saveFont(app.getPath('userData'), path.basename(p), new Uint8Array(data));
  });

  ipcMain.handle('font:read', async (_e, font: FontFile): Promise<Uint8Array> => readFont(app.getPath('userData'), font));

  ipcMain.handle('font:delete', async (_e, font: FontFile): Promise<void> => deleteFont(app.getPath('userData'), font));

  // ---- Print library and outcomes ----

  const libraryDir = path.join(app.getPath('userData'), 'library');
  ipcMain.handle(
    'library:save',
    async (
      _e,
      name: string,
      gcode: string,
      grams: number | null,
      cost: number | null,
      protectIds?: string[],
    ): Promise<LibrarySaveResult> => {
      if (typeof gcode !== 'string' || !gcode) return { ok: false, error: 'There is no G-code to save.' };
      return saveLibraryFile(
        libraryDir,
        String(name ?? 'print.gcode'),
        gcode,
        typeof grams === 'number' ? grams : null,
        typeof cost === 'number' ? cost : null,
        Array.isArray(protectIds) ? protectIds.map(String) : [],
      );
    },
  );
  ipcMain.handle('library:list', async (): Promise<LibraryListResult> => listLibrary(libraryDir));
  ipcMain.handle('library:read', async (_e, id: string): Promise<LibraryReadResult> => readLibraryFile(libraryDir, String(id ?? '')));
  ipcMain.handle('library:delete', async (_e, id: string): Promise<void> => deleteLibraryFile(libraryDir, String(id ?? '')));

  ipcMain.handle(
    'outcomes:list',
    async (): Promise<PrintOutcomeListResult> => listOutcomes(path.join(app.getPath('userData'), 'outcomes')),
  );
  ipcMain.handle(
    'outcomes:save',
    async (_e, input: PrintOutcomeInput): Promise<PrintOutcomeSaveResult> =>
      saveOutcome(path.join(app.getPath('userData'), 'outcomes'), input),
  );
  ipcMain.handle(
    'outcomes:delete',
    async (_e, id: string): Promise<void> => deleteOutcome(path.join(app.getPath('userData'), 'outcomes'), String(id ?? '')),
  );
}
