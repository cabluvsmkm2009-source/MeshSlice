// Answers the window about the programs that make shapes and G-code: STEP, CAD, OpenSCAD and the slicers.
import { app, ipcMain } from 'electron';
import path from 'node:path';
import type {
  ExternalSlicer,
  ExternalSliceRequest,
  CadExportItem,
  ExternalSliceResponse,
  OrcaReply,
  OpenScadRenderRequest,
  SlicerDownloadInfo,
  SlicerDownloadResult,
} from '../src/shared/api';
import type { ExternalEngine, PrintSettings } from '../src/core/types';
import { readOrcaSettings } from './orca-settings';
import { detectExternalSlicers, runExternalSlicer } from './external-slicer';
import { orcaProfilesFor, type OrcaProfiles } from './orca-profiles';
import { downloadSlicer, slicerDownloadInfo } from './slicer-download';
import { parseStepInMain, setStepWasmPath } from './step';
import { detectOpenScad, renderOpenScad } from './openscad';
import type { CadFeature } from '../src/core/cadPart';
import { CadEngine } from './cad-host';
import { plateWriter } from './plate-files';

export function registerEngineIpc(): void {
  // ---- STEP import ----

  setStepWasmPath(path.join(__dirname, '..', 'dist', 'occt-import-js.wasm'));
  ipcMain.handle('step:parse', (_e, name: string, data: Uint8Array) => parseStepInMain(name, data));

  // ---- CAD engine ----

  const cad = new CadEngine({
    worker: path.join(__dirname, 'cad-worker.cjs'),
    wasm: path.join(__dirname, '..', 'dist', 'opencascade.wasm'),
  });
  ipcMain.handle('cad:build', (_e, features: CadFeature[]) => cad.build(features));
  ipcMain.handle('cad:import', (_e, data: Uint8Array) => cad.import(data));
  ipcMain.handle('cad:export', (_e, items: CadExportItem[]) => cad.export(items));
  app.on('before-quit', () => cad.stop());

  // ---- OpenSCAD ----

  ipcMain.handle('openscad:detect', (_e, userPath: string) => detectOpenScad(userPath));
  ipcMain.handle('openscad:render', (_e, req: OpenScadRenderRequest) => renderOpenScad(req));

  // ---- External slicers (OrcaSlicer / PrusaSlicer) ----

  ipcMain.handle('slicer:detect', async (): Promise<ExternalSlicer[]> => detectExternalSlicers(app.getPath('userData')));

  const slicing = new Set<AbortController>();
  const cancelSlicing = () => {
    for (const run of slicing) run.abort();
  };
  ipcMain.on('slicer:cancel', cancelSlicing);
  // Nobody waits for the file any more.
  app.on('render-process-gone', cancelSlicing);
  app.on('will-quit', cancelSlicing);
  ipcMain.handle('slicer:run', async (_e, req: ExternalSliceRequest): Promise<ExternalSliceResponse> => {
    const run = new AbortController();
    slicing.add(run);
    try {
      return await runExternalSlicer(req, app.getPath('userData'), plateWriter(path.join(__dirname, 'plate-worker.cjs')), run.signal);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      slicing.delete(run);
    }
  });

  // ---- OrcaSlicer's own profiles ----

  const orcaReply = async <T>(job: (p: OrcaProfiles) => Promise<T>): Promise<OrcaReply<T>> => {
    try {
      return { ok: true, data: await job(orcaProfilesFor(app.getPath('userData'))) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  ipcMain.handle('orca:printers', async () => orcaReply((p) => p.printers()));
  ipcMain.handle('orca:settings', async (_e, settings: PrintSettings) =>
    orcaReply(() => readOrcaSettings(settings, app.getPath('userData'))),
  );
  ipcMain.handle('orca:options', async (_e, vendor: unknown, printer: unknown) =>
    orcaReply((p) => p.options(String(vendor), String(printer))),
  );
  ipcMain.handle('orca:set', async (_e, vendor: unknown, printer: unknown, process: unknown, filament: unknown) =>
    orcaReply((p) => p.set(String(vendor), String(printer), String(process), String(filament))),
  );

  ipcMain.handle('slicer:downloads', async (): Promise<SlicerDownloadInfo[]> => slicerDownloadInfo(app.getPath('userData')));

  let slicerDownloadRunning = false;
  ipcMain.handle('slicer:download', async (e, engine: ExternalEngine): Promise<SlicerDownloadResult> => {
    if (engine !== 'orca' && engine !== 'prusaslicer') {
      return { ok: false, error: 'Unknown slicing engine.' };
    }
    if (slicerDownloadRunning) return { ok: false, error: 'A slicer download is already running.' };
    slicerDownloadRunning = true;
    const sender = e.sender;
    try {
      return await downloadSlicer(engine, {
        userDataDir: app.getPath('userData'),
        onProgress: (p) => {
          if (!sender.isDestroyed()) sender.send('slicer:progress', p);
        },
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      slicerDownloadRunning = false;
    }
  });
}
