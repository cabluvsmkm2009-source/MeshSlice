import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  ExternalSliceRequest,
  MenuAction,
  MeshSliceApi,
  PrinterPushEvent,
  SlicerDownloadProgress,
  UpdateProgress,
} from '../src/shared/api';

// Menu picks can arrive before the page has mounted (for example right after a new window opens).
let menuActionCb: ((action: MenuAction) => void) | null = null;
let pendingMenuAction: MenuAction | null = null;
ipcRenderer.on('menu:action', (_e, action: MenuAction) => {
  if (menuActionCb) menuActionCb(action);
  else pendingMenuAction = action;
});

// The app can be opened again before the page has mounted.
let secondCb: (() => void) | null = null;
let pendingSecond = false;
ipcRenderer.on('app:second-instance', () => {
  if (secondCb) secondCb();
  else pendingSecond = true;
});

const api: MeshSliceApi = {
  openModels: () => ipcRenderer.invoke('dialog:openModels'),
  pathOfFile: (file) => webUtils.getPathForFile(file),
  openGcode: () => ipcRenderer.invoke('dialog:openGcode'),
  openScad: () => ipcRenderer.invoke('dialog:openScad'),
  openSvg: () => ipcRenderer.invoke('dialog:openSvg'),
  detectOpenScad: (userPath) => ipcRenderer.invoke('openscad:detect', userPath),
  renderScad: (req) => ipcRenderer.invoke('openscad:render', req),
  parseStep: (name, data) => ipcRenderer.invoke('step:parse', name, data),
  buildCad: (features) => ipcRenderer.invoke('cad:build', features),
  importCad: (data) => ipcRenderer.invoke('cad:import', data),
  exportCad: (items) => ipcRenderer.invoke('cad:export', items),
  saveGcode: (defaultName, content) => ipcRenderer.invoke('dialog:saveGcode', defaultName, content),
  saveBinary: (defaultName, data, kind) => ipcRenderer.invoke('dialog:saveBinary', defaultName, data, kind),
  save3mf: (defaultName, req) => ipcRenderer.invoke('export:3mf', defaultName, req),
  saveFiles: (defaultName, files) => ipcRenderer.invoke('dialog:saveFiles', defaultName, files),
  openFont: () => ipcRenderer.invoke('font:open'),
  readFont: (font) => ipcRenderer.invoke('font:read', font),
  deleteFont: (font) => ipcRenderer.invoke('font:delete', font),
  detectSlicers: () => ipcRenderer.invoke('slicer:detect'),
  runSlicer: (req: ExternalSliceRequest) => ipcRenderer.invoke('slicer:run', req),
  cancelSlicer: () => ipcRenderer.send('slicer:cancel'),
  orcaSettings: (settings) => ipcRenderer.invoke('orca:settings', settings),
  orcaPrinters: () => ipcRenderer.invoke('orca:printers'),
  orcaOptions: (vendor, printer) => ipcRenderer.invoke('orca:options', vendor, printer),
  orcaProfileSet: (vendor, printer, process, filament) => ipcRenderer.invoke('orca:set', vendor, printer, process, filament),
  slicerDownloads: () => ipcRenderer.invoke('slicer:downloads'),
  downloadSlicer: (engine) => ipcRenderer.invoke('slicer:download', engine),
  onSlicerProgress: (cb) => {
    const listener = (_e: unknown, p: SlicerDownloadProgress) => cb(p);
    ipcRenderer.on('slicer:progress', listener);
    return () => {
      ipcRenderer.removeListener('slicer:progress', listener);
    };
  },
  printerTest: (cfg) => ipcRenderer.invoke('printer:test', cfg),
  printerStatus: (cfg) => ipcRenderer.invoke('printer:status', cfg),
  printerWebcam: (cfg) => ipcRenderer.invoke('printer:webcam', cfg),
  printerPrint: (cfg, fileName, gcode) => ipcRenderer.invoke('printer:print', cfg, fileName, gcode),
  printerAction: (cfg, action) => ipcRenderer.invoke('printer:action', cfg, action),
  printerControl: (cfg, control) => ipcRenderer.invoke('printer:control', cfg, control),
  printerClearBed: (cfg) => ipcRenderer.invoke('printer:clearBed', cfg),
  failureCheck: (cfg) => ipcRenderer.invoke('failure:check', cfg),
  failureModel: () => ipcRenderer.invoke('failure:model'),
  failureModelDownload: () => ipcRenderer.invoke('failure:download'),
  failureModelDelete: () => ipcRenderer.invoke('failure:delete'),
  onFailureModelProgress: (cb) => {
    const listener = (_e: unknown, part: number) => cb(part);
    ipcRenderer.on('failure:progress', listener);
    return () => {
      ipcRenderer.removeListener('failure:progress', listener);
    };
  },
  pictureModel: () => ipcRenderer.invoke('picture:model'),
  pictureModelDownload: () => ipcRenderer.invoke('picture:download'),
  pictureModelDelete: () => ipcRenderer.invoke('picture:delete'),
  onPictureModelProgress: (cb) => {
    const listener = (_e: unknown, part: number) => cb(part);
    ipcRenderer.on('picture:progress', listener);
    return () => {
      ipcRenderer.removeListener('picture:progress', listener);
    };
  },
  pictureRead: (dataUrl) => ipcRenderer.invoke('picture:read', dataUrl),
  alertsInfo: () => ipcRenderer.invoke('alerts:info'),
  alertsSet: (patch) => ipcRenderer.invoke('alerts:set', patch),
  alertsTest: () => ipcRenderer.invoke('alerts:test'),
  alertsSend: (alert) => ipcRenderer.send('alerts:send', alert),
  phoneInfo: () => ipcRenderer.invoke('phone:info'),
  phoneSet: (on) => ipcRenderer.invoke('phone:set', on),
  phoneSetLan: (allow) => ipcRenderer.invoke('phone:setLan', allow),
  phoneNewLink: () => ipcRenderer.invoke('phone:newLink'),
  phoneSync: (state) => ipcRenderer.send('phone:sync', state),
  printerPushWatch: (printers) => ipcRenderer.send('printer:pushWatch', printers),
  onPrinterPush: (cb) => {
    const listener = (_e: unknown, event: PrinterPushEvent) => cb(event);
    ipcRenderer.on('printer:push', listener);
    return () => {
      ipcRenderer.removeListener('printer:push', listener);
    };
  },
  librarySave: (name, gcode, grams, cost, protectIds) => ipcRenderer.invoke('library:save', name, gcode, grams, cost, protectIds),
  libraryList: () => ipcRenderer.invoke('library:list'),
  libraryRead: (id) => ipcRenderer.invoke('library:read', id),
  libraryDelete: (id) => ipcRenderer.invoke('library:delete', id),
  obicoPrinters: (url, token) => ipcRenderer.invoke('obico:printers', url, token),
  obicoTest: (url, token) => ipcRenderer.invoke('obico:test', url, token),
  obicoAction: (cfg, action) => ipcRenderer.invoke('obico:action', cfg, action),
  spoolmanTest: (url) => ipcRenderer.invoke('spoolman:test', url),
  spoolmanSpools: (url) => ipcRenderer.invoke('spoolman:spools', url),
  spoolmanUse: (url, spoolId, grams) => ipcRenderer.invoke('spoolman:use', url, spoolId, grams),
  secretsLoad: () => ipcRenderer.invoke('secrets:load'),
  secretsSave: (id, secrets) => ipcRenderer.invoke('secrets:save', id, secrets),
  secretsDelete: (id) => ipcRenderer.invoke('secrets:delete', id),
  stateStored: () => ipcRenderer.send('app:stored'),
  storageReachesDisk: (text) => ipcRenderer.invoke('app:storageReachesDisk', text),
  queueSent: () => ipcRenderer.invoke('queue:sent'),
  queueSending: (id) => ipcRenderer.invoke('queue:sending', id),
  queueNotSent: (id) => ipcRenderer.invoke('queue:notSent', id),
  trayStatus: (status) => ipcRenderer.send('tray:status', status),
  outcomesList: () => ipcRenderer.invoke('outcomes:list'),
  outcomesSave: (outcome) => ipcRenderer.invoke('outcomes:save', outcome),
  outcomesDelete: (id) => ipcRenderer.invoke('outcomes:delete', id),
  appVersion: () => ipcRenderer.invoke('app:version'),
  updateFeedGet: () => ipcRenderer.invoke('update:feedGet'),
  updateFeedSet: (feedUrl) => ipcRenderer.invoke('update:feedSet', feedUrl),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (cb) => {
    const listener = (_e: unknown, p: UpdateProgress) => cb(p);
    ipcRenderer.on('update:progress', listener);
    return () => {
      ipcRenderer.removeListener('update:progress', listener);
    };
  },
  onMenuAction: (cb) => {
    menuActionCb = cb;
    if (pendingMenuAction) {
      const action = pendingMenuAction;
      pendingMenuAction = null;
      cb(action);
    }
    return () => {
      if (menuActionCb === cb) menuActionCb = null;
    };
  },
  importSettings: () => ipcRenderer.invoke('settings:import'),
  exportSettings: (defaultName, content) => ipcRenderer.invoke('settings:export', defaultName, content),
  recoverySave: (content) => ipcRenderer.invoke('recovery:save', content),
  recoveryPeek: () => ipcRenderer.invoke('recovery:peek'),
  recoveryKeepFailed: () => ipcRenderer.invoke('recovery:keepFailed'),
  recoveryClear: () => ipcRenderer.invoke('recovery:clear'),
  saveProject: (defaultName, content) => ipcRenderer.invoke('project:save', defaultName, content),
  openProject: () => ipcRenderer.invoke('project:open'),
  openProjectPath: (filePath) => ipcRenderer.invoke('project:openPath', filePath),
  setDirty: (dirty) => ipcRenderer.send('app:dirty', dirty),
  onAskClose: (cb) => {
    const listener = (_e: unknown, kind: unknown, id: number) => cb(kind === 'window' || kind === 'dirty-window' ? kind : 'dirty', id);
    ipcRenderer.on('app:ask-close', listener);
    return () => {
      ipcRenderer.removeListener('app:ask-close', listener);
    };
  },
  answerClose: (answer, id) => ipcRenderer.send('app:answer-close', answer, id),
  onSecondInstance: (cb) => {
    secondCb = cb;
    if (pendingSecond) {
      pendingSecond = false;
      cb();
    }
    return () => {
      if (secondCb === cb) secondCb = null;
    };
  },
  afterCrash: () => ipcRenderer.invoke('app:crashed'),
  logProblem: (text) => ipcRenderer.send('app:problem', text),
  answerSecondInstance: (openNew) => ipcRenderer.send('app:answer-second-instance', openNew),
};

contextBridge.exposeInMainWorld('api', api);
