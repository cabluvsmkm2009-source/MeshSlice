import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import type { ObicoPrinterSummary, PrinterConfig, PrinterKind, SpoolmanSpoolSummary } from '../../shared/api';
import { filamentGrams, formatDuration, jobCost } from '../../core/printInfo';
import { printFileName, type PrintJob } from '../../shared/print';
import { printJobStats } from '../../core/printStats';
import { PrinterControls } from './PrinterControls';
import { KIND_LABEL, PrinterExtras, extrasOf, extrasProblem, extrasToConfig, type PrinterExtraValues } from './PrinterExtras';
import { FailureNoteBox } from './FailureNoteBox';
import { SpoolPanel } from './SpoolPanel';
import { gramsLeft, spoolProblem } from '../../core/spools';

const STATE_LABEL: Record<string, string> = {
  idle: 'Idle',
  printing: 'Printing',
  paused: 'Paused',
  error: 'Error',
  offline: 'Offline',
};
const JOB_LABEL: Record<PrintJob['state'], string> = {
  printing: 'Printing',
  completed: 'Finished',
  cancelled: 'Stopped',
  error: 'Error',
};
const LIVE_LOAD_TIMEOUT_MS = 8000;

function printerUid(): string {
  return `printer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Changes when the printer, its address or its webcam URL changes. */
function webcamKey(p: PrinterConfig): string {
  return `${p.id}|${p.url}|${p.webcamUrl ?? ''}|${p.webcamStreamUrl ?? ''}`;
}

/** Resolve an optional live MJPEG stream URL on the printer address. Returns '' when invalid. */
function streamUrlFor(p: PrinterConfig): string {
  const raw = String(p.webcamStreamUrl ?? '').trim();
  if (!raw) return '';
  try {
    const rootRaw = p.url.trim();
    const root = new URL(/^https?:\/\//i.test(rootRaw) ? rootRaw : `http://${rootRaw}`);
    const base = root.href.endsWith('/') ? root.href : `${root.href}/`;
    const url = new URL(raw, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

/** Name shown when the user leaves the name empty: the host from the address. */
function defaultPrinterName(rawUrl: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`);
    return u.hostname || 'Printer';
  } catch {
    return 'Printer';
  }
}

/** Modal to manage printers, send the sliced plate and watch the print. */
export function PrintDialog({ onClose }: { onClose: () => void }) {
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const filamentPricePerKg = useStore((s) => s.filamentPricePerKg);
  const printHistory = useStore((s) => s.printHistory);
  const printStatus = useStore((s) => s.printStatus);
  const projectName = useStore((s) => s.projectName);
  const activePlateName = useStore((s) => s.activePlateName);
  const gcode = useStore((s) => s.gcode);
  const sliceStats = useStore((s) => s.sliceStats);
  const filamentDiameter = useStore((s) => s.settings.filamentDiameter);
  const busy = useStore((s) => s.busy);

  const savePrinter = useStore((s) => s.savePrinter);
  const removePrinter = useStore((s) => s.removePrinter);
  const setActivePrinter = useStore((s) => s.setActivePrinter);
  const setFilamentPricePerKg = useStore((s) => s.setFilamentPricePerKg);
  const clearPrintHistory = useStore((s) => s.clearPrintHistory);
  const retryPrint = useStore((s) => s.retryPrint);
  const enqueueCurrent = useStore((s) => s.enqueueCurrent);
  const printAlerts = useStore((s) => s.printAlerts);
  const testPrinter = useStore((s) => s.testPrinter);
  const sendPrint = useStore((s) => s.sendPrint);
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const startPrintWatch = useStore((s) => s.startPrintWatch);
  const printerAction = useStore((s) => s.printerAction);
  const obicoPrinters = useStore((s) => s.obicoPrinters);
  const obicoAction = useStore((s) => s.obicoAction);
  const spoolmanSpools = useStore((s) => s.spoolmanSpools);
  const spoolmanUse = useStore((s) => s.spoolmanUse);
  const spools = useStore((s) => s.spools);

  const [editing, setEditing] = useState<PrinterConfig | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PrinterKind>('octoprint');
  const [url, setUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webcamUrl, setWebcamUrl] = useState('');
  const [webcamStreamUrl, setWebcamStreamUrl] = useState('');
  const [extras, setExtras] = useState<PrinterExtraValues>({});
  const [obicoUrl, setObicoUrl] = useState('');
  const [obicoToken, setObicoToken] = useState('');
  const [obicoPrinterId, setObicoPrinterId] = useState('');
  const [obicoList, setObicoList] = useState<ObicoPrinterSummary[]>([]);
  const [obicoLoading, setObicoLoading] = useState(false);
  const [obicoError, setObicoError] = useState<string | null>(null);
  const [spoolmanUrl, setSpoolmanUrl] = useState('');
  const [spoolmanSpoolId, setSpoolmanSpoolId] = useState('');
  const [spoolmanList, setSpoolmanList] = useState<SpoolmanSpoolSummary[]>([]);
  const [spoolmanLoading, setSpoolmanLoading] = useState(false);
  const [spoolmanError, setSpoolmanError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [webcam, setWebcam] = useState<{ dataUrl: string | null; error: string | null }>({
    dataUrl: null,
    error: null,
  });
  const [liveError, setLiveError] = useState<'failed' | 'timeout' | null>(null);
  const [liveReady, setLiveReady] = useState(false);
  const [liveNonce, setLiveNonce] = useState(0);
  const webcamBusy = useRef(false);
  const webcamSeq = useRef(0);

  // Watching runs at app level and continues after this dialog closes.
  useEffect(() => {
    startPrintWatch();
  }, [startPrintWatch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const activePrinter = printers.find((p) => p.id === activePrinterId) ?? null;
  // A new printer, address or webcam URL starts a fresh picture.
  const activePrinterKey = activePrinter ? webcamKey(activePrinter) : '';
  const liveStream = activePrinter ? streamUrlFor(activePrinter) : '';

  // Read one webcam snapshot for the selected printer. Answers for an older printer or URL are dropped.
  const loadWebcam = useCallback(async () => {
    const cur = useStore.getState();
    const p = cur.printers.find((x) => x.id === cur.activePrinterId);
    if (!p || webcamBusy.current || typeof window.api?.printerWebcam !== 'function') return;
    const key = webcamKey(p);
    const seq = webcamSeq.current;
    webcamBusy.current = true;
    const current = () => {
      if (seq !== webcamSeq.current) return false;
      const now = useStore.getState();
      const still = now.printers.find((x) => x.id === now.activePrinterId);
      return !!still && webcamKey(still) === key;
    };
    try {
      const res = await window.api.printerWebcam(p);
      if (!current()) return;
      if (res.ok && res.dataUrl) {
        setWebcam({ dataUrl: res.dataUrl, error: null });
        // Keep the latest frame in memory so a failed print outcome can save it.
        useStore.setState({ printWebcamFrame: res.dataUrl });
      } else setWebcam((w) => ({ dataUrl: w.dataUrl, error: res.error ?? 'The webcam did not answer.' }));
    } catch {
      if (current()) setWebcam((w) => ({ dataUrl: w.dataUrl, error: 'Could not read the webcam picture.' }));
    } finally {
      if (seq === webcamSeq.current) webcamBusy.current = false;
    }
  }, []);

  useEffect(() => {
    // A new key drops any request that is still in flight.
    webcamSeq.current += 1;
    webcamBusy.current = false;
    setWebcam({ dataUrl: null, error: null });
    setLiveError(null);
    setLiveReady(false);
    setLiveNonce(0);
    if (!activePrinterKey) return;
    void loadWebcam();
    // A live MJPEG stream is the main view; keep a slow snapshot fallback. Without a stream, refresh every 2 seconds.
    const streamOn = !!(activePrinter && String(activePrinter.webcamStreamUrl ?? '').trim());
    const timer = window.setInterval(() => void loadWebcam(), streamOn ? 15000 : 2000);
    return () => {
      webcamSeq.current += 1;
      window.clearInterval(timer);
    };
  }, [activePrinterKey, loadWebcam, activePrinter]);

  // The image load event fires when the first stream frame is shown. If no frame arrives, keep the snapshot only.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new try starts the time again.
  useEffect(() => {
    if (!liveStream || liveError || liveReady) return;
    const timer = window.setTimeout(() => setLiveError('timeout'), LIVE_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [liveStream, liveError, liveReady, liveNonce]);

  const refreshWebcam = () => {
    setLiveError(null);
    setLiveReady(false);
    setLiveNonce((n) => n + 1);
    void loadWebcam();
  };

  const startAdd = () => {
    setEditing({ id: '', name: '', kind: 'octoprint', url: '', apiKey: '' });
    setName('');
    setKind('octoprint');
    setUrl('');
    setApiKey('');
    setWebcamUrl('');
    setWebcamStreamUrl('');
    setExtras({});
    setObicoUrl('');
    setObicoToken('');
    setObicoPrinterId('');
    setObicoList([]);
    setObicoError(null);
    setSpoolmanUrl('');
    setSpoolmanSpoolId('');
    setSpoolmanList([]);
    setSpoolmanError(null);
    setTestResult(null);
  };

  const startEdit = (p: PrinterConfig) => {
    setEditing(p);
    setName(p.name);
    setKind(p.kind);
    setUrl(p.url);
    setApiKey(p.apiKey);
    setWebcamUrl(p.webcamUrl ?? '');
    setWebcamStreamUrl(p.webcamStreamUrl ?? '');
    setExtras(extrasOf(p));
    setObicoUrl(p.obicoUrl ?? '');
    setObicoToken(p.obicoToken ?? '');
    setObicoPrinterId(p.obicoPrinterId ?? '');
    setObicoList([]);
    setObicoError(null);
    setSpoolmanUrl(p.spoolmanUrl ?? '');
    setSpoolmanSpoolId(p.spoolmanSpoolId ?? '');
    setSpoolmanList([]);
    setSpoolmanError(null);
    setTestResult(null);
  };

  const formConfig = (): PrinterConfig => ({
    id: editing?.id || printerUid(),
    name: name.trim() || defaultPrinterName(url.trim()),
    kind,
    url: url.trim(),
    apiKey: apiKey.trim(),
    webcamUrl: webcamUrl.trim(),
    ...(webcamStreamUrl.trim() ? { webcamStreamUrl: webcamStreamUrl.trim() } : {}),
    obicoUrl: obicoUrl.trim(),
    obicoToken: obicoToken.trim(),
    obicoPrinterId: obicoPrinterId.trim(),
    spoolmanUrl: spoolmanUrl.trim(),
    spoolmanSpoolId: spoolmanSpoolId.trim(),
    // The spool is picked outside this form.
    ...(editing?.spoolId ? { spoolId: printers.find((p) => p.id === editing.id)?.spoolId ?? '' } : {}),
    ...extrasToConfig(kind, extras),
  });

  const onSave = () => {
    if (!url.trim()) {
      setTestResult({ ok: false, text: 'Add the printer address, for example http://octopi.local.' });
      return;
    }
    const missing = extrasProblem(kind, apiKey, extras);
    if (missing) {
      setTestResult({ ok: false, text: missing });
      return;
    }
    if (obicoToken.trim() && !obicoPrinterId.trim()) {
      setTestResult({ ok: false, text: 'Pick an Obico printer from the list, or clear the Obico token.' });
      return;
    }
    if (!obicoToken.trim() && obicoPrinterId.trim()) {
      setTestResult({ ok: false, text: 'Add the Obico API token, or set the Obico printer to Not linked.' });
      return;
    }
    if (spoolmanUrl.trim() && !spoolmanSpoolId.trim()) {
      setTestResult({ ok: false, text: 'Pick a Spoolman spool from the list, or clear the Spoolman server address.' });
      return;
    }
    savePrinter(formConfig());
    setEditing(null);
    setTestResult(null);
  };

  const loadObico = async () => {
    setObicoError(null);
    if (!obicoToken.trim()) {
      setObicoError('Add the Obico API token first.');
      return;
    }
    setObicoLoading(true);
    const res = await obicoPrinters(obicoUrl.trim(), obicoToken.trim());
    setObicoLoading(false);
    if (!res.ok) {
      setObicoError(res.error ?? 'Obico did not answer.');
      return;
    }
    const list = res.printers ?? [];
    setObicoList(list);
    if (list.length === 0) setObicoError('This Obico account has no printers yet. Add the printer in Obico first.');
    else if (obicoPrinterId.trim() && !list.some((p) => p.id === obicoPrinterId.trim()))
      setObicoError('The linked printer is not in this Obico account. Pick the printer again.');
  };

  const loadSpools = async () => {
    setSpoolmanError(null);
    setSpoolmanLoading(true);
    const res = await spoolmanSpools(spoolmanUrl.trim());
    setSpoolmanLoading(false);
    if (!res.ok) {
      setSpoolmanError(res.error ?? 'Spoolman did not answer.');
      return;
    }
    const list = res.spools ?? [];
    setSpoolmanList(list);
    if (list.length === 0) setSpoolmanError('Spoolman has no spools yet. Add the spool in Spoolman first.');
    else if (spoolmanSpoolId.trim() && !list.some((s) => s.id === spoolmanSpoolId.trim()))
      setSpoolmanError('The linked spool is not in this Spoolman server. Pick the spool again.');
  };

  const onTest = async () => {
    if (!url.trim()) {
      setTestResult({ ok: false, text: 'Add the printer address first.' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    const res = await testPrinter(formConfig());
    setTesting(false);
    if (res.ok) {
      setTestResult({
        ok: true,
        text: res.version ? `Connected to ${res.version}.` : `Connected to ${KIND_LABEL[kind]}.`,
      });
    } else {
      setTestResult({ ok: false, text: res.error ?? 'The printer did not answer.' });
    }
  };

  const onDelete = () => {
    if (!editing?.id) return;
    if (!window.confirm(`Remove the printer "${editing.name}"?`)) return;
    removePrinter(editing.id);
    setEditing(null);
    setTestResult(null);
  };

  const onUseFilament = () => {
    const text = window.prompt('How many grams of filament did you use from this spool?', '');
    if (text === null || text.trim() === '') return;
    void spoolmanUse(Number(text.trim().replace(',', '.')));
  };

  const fileName = printFileName(projectName, activePlateName);
  const grams = gcode ? filamentGrams(gcode, sliceStats, filamentDiameter) : null;
  const cost = jobCost(grams, filamentPricePerKg);
  const historyStats = printJobStats(printHistory);
  const activeAlert = activePrinter ? printAlerts[activePrinter.id] : '';

  const onSend = async () => {
    if (!gcode || !activePrinter) return;
    const short = spoolProblem(activePrinter, gramsLeft(activePrinter, spools, printStatus), grams);
    const question =
      activePrinter.kind === 'bambu' && activePrinter.bambuMode !== 'developer'
        ? `Open "${fileName}" in Bambu Connect for ${activePrinter.name}?`
        : `Upload "${fileName}" and start printing on ${activePrinter.name}?`;
    if (!window.confirm(short ? `${short}\n\n${question}` : question)) return;
    await sendPrint();
  };

  const onCancelJob = () => {
    if (!window.confirm('Stop the print on the printer? This cannot be undone.')) return;
    void printerAction('cancel');
  };

  const st = printStatus;
  const jobActive = !!st && (st.state === 'printing' || st.state === 'paused');

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card print-modal" role="dialog" aria-label="Print">
        <div className="modal-head">
          <div className="modal-title">Print</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">Printer</span>
              <button className="btn small" onClick={startAdd}>
                Add printer
              </button>
            </div>
            {printers.length === 0 && !editing && (
              <p className="muted small">
                No printers yet. Add an OctoPrint server, a Klipper printer with Moonraker, a Prusa printer with PrusaLink, or a Bambu Lab
                printer.
              </p>
            )}
            {printers.length > 0 && (
              <div className="chips">
                {printers.map((p) => (
                  <button key={p.id} className={`chip ${p.id === activePrinterId ? 'active' : ''}`} onClick={() => setActivePrinter(p.id)}>
                    {p.name} · {KIND_LABEL[p.kind]}
                  </button>
                ))}
                {activePrinter && (
                  <button className="btn small" onClick={() => startEdit(activePrinter)}>
                    Edit
                  </button>
                )}
              </div>
            )}
            {editing && (
              <>
                <div className="print-form">
                  <div className="field">
                    <span className="field-label">Name</span>
                    <div className="field-input">
                      <input type="text" value={name} placeholder="My printer" onChange={(e) => setName(e.target.value)} />
                    </div>
                  </div>
                  <div className="field">
                    <span className="field-label">Type</span>
                    <select value={kind} onChange={(e) => setKind(e.target.value as PrinterKind)}>
                      <option value="octoprint">OctoPrint</option>
                      <option value="moonraker">Klipper (Moonraker)</option>
                      <option value="prusalink">PrusaLink (local)</option>
                      <option value="bambu">Bambu Lab</option>
                    </select>
                  </div>
                  <div className="field">
                    <span className="field-label">Address</span>
                    <div className="field-input">
                      <input
                        type="text"
                        value={url}
                        placeholder={
                          kind === 'octoprint'
                            ? 'http://octopi.local'
                            : kind === 'bambu'
                              ? 'IP address, for example 192.168.1.50'
                              : kind === 'prusalink'
                                ? 'http://prusalink.local'
                                : 'http://klipper.local:7125'
                        }
                        onChange={(e) => setUrl(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <span className="field-label">
                      {kind === 'bambu' ? 'LAN access code' : 'API key'}
                      {kind === 'moonraker' ? ' (optional)' : ''}
                    </span>
                    <div className="field-input">
                      <input
                        type="password"
                        value={apiKey}
                        placeholder={
                          kind === 'octoprint'
                            ? 'From OctoPrint settings'
                            : kind === 'bambu'
                              ? 'From the network page on the printer'
                              : kind === 'prusalink'
                                ? 'From the PrusaLink web page'
                                : 'Only if your setup asks for one'
                        }
                        onChange={(e) => setApiKey(e.target.value)}
                      />
                    </div>
                  </div>
                  <PrinterExtras kind={kind} value={extras} onChange={(patch) => setExtras((v) => ({ ...v, ...patch }))} />
                  <div className="field wide">
                    <span className="field-label">Webcam URL (optional)</span>
                    <div className="field-input">
                      <input
                        type="text"
                        value={webcamUrl}
                        placeholder="/webcam/?action=snapshot"
                        onChange={(e) => setWebcamUrl(e.target.value)}
                      />
                    </div>
                    <span className="muted small">
                      {kind === 'bambu'
                        ? 'Leave empty to use the built-in camera of an A1 or P1. Other models need the snapshot URL of a separate camera.'
                        : 'Leave empty to use the default webcam on the printer address. A full snapshot URL or a path on the printer both work. On Klipper the camera is often served by Mainsail or Fluidd: use their address.'}
                    </span>
                  </div>
                  <div className="field wide">
                    <span className="field-label">Live stream URL (optional)</span>
                    <div className="field-input">
                      <input
                        type="text"
                        value={webcamStreamUrl}
                        placeholder="/webcam/?action=stream"
                        onChange={(e) => setWebcamStreamUrl(e.target.value)}
                      />
                    </div>
                    <span className="muted small">
                      An MJPEG stream for live view, for example /webcam/?action=stream. The stream loads directly from the camera, so it
                      must not need the API key. Leave it empty to use only snapshots.
                    </span>
                  </div>
                  <div className="field wide">
                    <span className="field-label">Obico (optional)</span>
                    <span className="muted small">
                      Link the printer to Obico to see its AI failure detection in the Status box. The printer needs the Obico plugin for
                      OctoPrint or the obico agent for Klipper. Leave the token empty to skip Obico.
                    </span>
                  </div>
                  <div className="field">
                    <span className="field-label">Obico server</span>
                    <div className="field-input">
                      <input
                        type="text"
                        value={obicoUrl}
                        placeholder="https://app.obico.io"
                        onChange={(e) => {
                          setObicoUrl(e.target.value);
                          setObicoList([]);
                          setObicoPrinterId('');
                          setObicoError(null);
                        }}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <span className="field-label">Obico API token</span>
                    <div className="field-input">
                      <input
                        type="password"
                        value={obicoToken}
                        placeholder="From your Obico account settings"
                        onChange={(e) => {
                          setObicoToken(e.target.value);
                          setObicoList([]);
                          setObicoPrinterId('');
                          setObicoError(null);
                        }}
                      />
                    </div>
                  </div>
                  <div className="field wide">
                    <span className="field-label">Obico printer</span>
                    <div className="print-actions">
                      <button className="btn small" disabled={obicoLoading} onClick={() => void loadObico()}>
                        {obicoLoading ? 'Loading…' : 'Load printers'}
                      </button>
                      <select
                        value={obicoPrinterId}
                        onChange={(e) => {
                          const id = e.target.value;
                          setObicoPrinterId(id);
                          const picked = obicoList.find((p) => p.id === id);
                          if (picked && !name.trim()) setName(picked.name);
                        }}
                      >
                        <option value="">Not linked</option>
                        {obicoPrinterId.trim() && !obicoList.some((p) => p.id === obicoPrinterId.trim()) && (
                          <option value={obicoPrinterId.trim()}>Linked printer ({obicoPrinterId.trim()})</option>
                        )}
                        {obicoList.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.agentConnected ? '' : ' (plugin not connected)'}
                          </option>
                        ))}
                      </select>
                    </div>
                    {obicoError && <div className="print-result err">{obicoError}</div>}
                  </div>
                  <div className="field wide">
                    <span className="field-label">Spoolman (optional)</span>
                    <span className="muted small">
                      Link a Spoolman spool to see how much filament is left, and to subtract the filament used when a print finishes.
                    </span>
                  </div>
                  <div className="field">
                    <span className="field-label">Spoolman server</span>
                    <div className="field-input">
                      <input
                        type="text"
                        value={spoolmanUrl}
                        placeholder="http://spoolman.local:7912"
                        onChange={(e) => {
                          setSpoolmanUrl(e.target.value);
                          setSpoolmanList([]);
                          setSpoolmanSpoolId('');
                          setSpoolmanError(null);
                        }}
                      />
                    </div>
                  </div>
                  <div className="field wide">
                    <span className="field-label">Spoolman spool</span>
                    <div className="print-actions">
                      <button className="btn small" disabled={spoolmanLoading} onClick={() => void loadSpools()}>
                        {spoolmanLoading ? 'Loading…' : 'Load spools'}
                      </button>
                      <select value={spoolmanSpoolId} onChange={(e) => setSpoolmanSpoolId(e.target.value)}>
                        <option value="">Not linked</option>
                        {spoolmanSpoolId.trim() && !spoolmanList.some((s) => s.id === spoolmanSpoolId.trim()) && (
                          <option value={spoolmanSpoolId.trim()}>Linked spool #{spoolmanSpoolId.trim()}</option>
                        )}
                        {spoolmanList.map((s) => (
                          <option key={s.id} value={s.id}>
                            #{s.id} · {s.name} · {s.remainingWeight !== null ? `${s.remainingWeight.toFixed(0)} g` : 'weight unknown'}
                          </option>
                        ))}
                      </select>
                    </div>
                    {spoolmanError && <div className="print-result err">{spoolmanError}</div>}
                  </div>
                </div>
                <div className="print-actions">
                  <button className="btn primary" onClick={onSave}>
                    Save
                  </button>
                  <button className="btn" disabled={testing} onClick={() => void onTest()}>
                    {testing ? 'Testing…' : 'Test connection'}
                  </button>
                  {editing.id && (
                    <button className="btn danger" onClick={onDelete}>
                      Delete
                    </button>
                  )}
                  <button
                    className="btn"
                    onClick={() => {
                      setEditing(null);
                      setTestResult(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
            {testResult && <div className={`print-result ${testResult.ok ? 'ok' : 'err'}`}>{testResult.text}</div>}
          </div>

          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">Job</span>
            </div>
            {!gcode ? (
              <p className="muted small">No G-code yet. Slice the plate first, then come back here to print.</p>
            ) : (
              <>
                <div className="print-grid">
                  <div>
                    <span className="muted">File</span>
                    <span>{fileName}</span>
                  </div>
                  <div>
                    <span className="muted">Filament</span>
                    <span>{grams !== null ? `${grams.toFixed(1)} g` : 'Unknown'}</span>
                  </div>
                  <div>
                    <span className="muted">Cost</span>
                    <span>{cost !== null ? `$${cost.toFixed(2)}` : '—'}</span>
                  </div>
                </div>
                <div className="print-actions">
                  <button className="btn primary" disabled={!activePrinter || busy} onClick={() => void onSend()}>
                    Upload and print
                  </button>
                  <button className="btn" disabled={!activePrinter || busy} onClick={() => void enqueueCurrent(activePrinterId)}>
                    Add to queue
                  </button>
                  <span className="muted small">MeshSlice Studio asks you before the print starts, directly or from the queue.</span>
                </div>
              </>
            )}
          </div>

          {activePrinter && (
            <div className="print-section">
              <div className="print-section-head">
                <span className="print-section-title">Status · {activePrinter.name}</span>
                <button className="btn small" onClick={() => void refreshPrinterStatus()}>
                  Refresh
                </button>
              </div>
              {!st && <p className="muted small">Checking the printer…</p>}
              {st && (
                <>
                  <div className="print-status-line">
                    <span className={`print-state ${st.state}`}>
                      {st.obico?.pausedByObico && st.state === 'paused'
                        ? 'Paused by Obico'
                        : st.busy
                          ? 'Busy'
                          : (STATE_LABEL[st.state] ?? st.state)}
                    </span>
                    {st.stateText && <span className="muted small">{st.stateText}</span>}
                    {st.fileName && <span className="print-file">{st.fileName}</span>}
                  </div>
                  {st.state === 'offline' && st.error && <div className="print-result err">{st.error}</div>}
                  {activeAlert && <div className="print-result err">Built-in check: {activeAlert}</div>}
                  <FailureNoteBox printerId={activePrinter.id} />
                  {jobActive && (
                    <div className="progress">
                      <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, st.progress))}%` }} />
                    </div>
                  )}
                  {st.state !== 'offline' && (
                    <div className="print-grid">
                      <div>
                        <span className="muted">Progress</span>
                        <span>{jobActive ? `${st.progress.toFixed(0)} %` : '—'}</span>
                      </div>
                      {st.layer !== null && (
                        <div>
                          <span className="muted">Layer</span>
                          <span>
                            {st.layer}
                            {st.layers ? ` / ${st.layers}` : ''}
                          </span>
                        </div>
                      )}
                      <div>
                        <span className="muted">Nozzle</span>
                        <span>
                          {st.nozzleTemp !== null ? `${Math.round(st.nozzleTemp)} °C` : '—'}
                          {st.nozzleTarget !== null ? ` → ${Math.round(st.nozzleTarget)} °C` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="muted">Bed</span>
                        <span>
                          {st.bedTemp !== null ? `${Math.round(st.bedTemp)} °C` : '—'}
                          {st.bedTarget !== null ? ` → ${Math.round(st.bedTarget)} °C` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="muted">Elapsed</span>
                        <span>{formatDuration(st.timeElapsed)}</span>
                      </div>
                      <div>
                        <span className="muted">Remaining</span>
                        <span>{formatDuration(st.timeRemaining)}</span>
                      </div>
                    </div>
                  )}
                  {jobActive && (
                    <div className="print-actions">
                      {st.state === 'printing' && (
                        <button className="btn" onClick={() => void printerAction('pause')}>
                          Pause
                        </button>
                      )}
                      {st.state === 'paused' && (
                        <button className="btn" onClick={() => void printerAction('resume')}>
                          Resume
                        </button>
                      )}
                      <button className="btn danger" onClick={onCancelJob}>
                        Cancel print
                      </button>
                    </div>
                  )}
                  {st.obico && (
                    <div className="obico-box">
                      {st.obico.error ? (
                        <div className="print-result err">{st.obico.error}</div>
                      ) : (
                        <>
                          {st.obico.alerted && (
                            <div className="print-result err">
                              Obico detected a possible print failure. Look at the webcam and the print before you go on.
                            </div>
                          )}
                          {st.obico.pausedByObico && (
                            <div className="print-result err">Obico paused this print because it detected a possible failure.</div>
                          )}
                          <div className="print-grid">
                            <div>
                              <span className="muted">Obico</span>
                              <span>
                                {st.obico.watching
                                  ? 'Watching the print'
                                  : st.obico.muted
                                    ? 'Alerts muted for this print'
                                    : st.obico.notWatchingReason || (st.obico.printing ? 'Not watching' : 'No active print')}
                              </span>
                            </div>
                            {st.obico.printing && st.obico.risk !== null && (
                              <div>
                                <span className="muted">Failure risk</span>
                                <span>{Math.round(st.obico.risk * 100)} %</span>
                              </div>
                            )}
                            <div>
                              <span className="muted">Obico plugin</span>
                              <span>{st.obico.agentConnected ? 'Connected' : 'Not connected'}</span>
                            </div>
                          </div>
                          {st.obico.printing && st.obico.agentConnected && (st.obico.alerted || !st.obico.muted) && (
                            <div className="print-actions">
                              {st.obico.alerted && (
                                <button className="btn" onClick={() => void obicoAction('acknowledge')}>
                                  Acknowledge alert
                                </button>
                              )}
                              {!st.obico.muted && (
                                <button className="btn" onClick={() => void obicoAction('mute')}>
                                  Mute alerts for this print
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {st.spoolman && (
                    <div className="spoolman-box">
                      {st.spoolman.error ? (
                        <div className="print-result err">{st.spoolman.error}</div>
                      ) : (
                        <div className="spoolman-line">
                          <span className="muted">Spoolman</span>
                          {st.spoolman.colorHex && (
                            <span
                              className="spool-dot"
                              style={{ background: `#${st.spoolman.colorHex}` }}
                              title={`#${st.spoolman.colorHex}`}
                            />
                          )}
                          <span>
                            #{st.spoolman.spoolId} · {st.spoolman.name}
                          </span>
                          <span className="muted small">
                            {st.spoolman.remainingWeight !== null ? `${st.spoolman.remainingWeight.toFixed(1)} g left` : 'Weight unknown'}
                          </span>
                          <button
                            className="btn small"
                            onClick={onUseFilament}
                            title="Subtract filament you used from the linked Spoolman spool"
                          >
                            Use filament…
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {activePrinter && (
            <div className="print-section">
              <div className="print-section-head">
                <span className="print-section-title">Controls · {activePrinter.name}</span>
              </div>
              <PrinterControls printer={activePrinter} />
            </div>
          )}

          {activePrinter && (
            <div className="print-section">
              <div className="print-section-head">
                <span className="print-section-title">Webcam · {activePrinter.name}</span>
                <button className="btn small" onClick={refreshWebcam}>
                  Refresh
                </button>
              </div>
              {liveStream && !liveError && (
                <>
                  <img
                    key={liveNonce}
                    className="webcam-shot"
                    src={liveStream}
                    alt="Printer webcam live view"
                    onLoad={() => setLiveReady(true)}
                    onError={() => setLiveError('failed')}
                  />
                  <p className="muted small">Live stream: {liveStream}. If the stream does not load, use the snapshot below.</p>
                </>
              )}
              {liveStream && liveError && (
                <div className="print-result err">
                  {liveError === 'timeout'
                    ? `The live stream did not send a picture within ${LIVE_LOAD_TIMEOUT_MS / 1000} seconds: ${liveStream}.`
                    : `The live stream did not load: ${liveStream}.`}{' '}
                  Check the Live stream URL and click Refresh; the snapshot below is still used.
                </div>
              )}
              {webcam.dataUrl ? (
                <img className="webcam-shot" src={webcam.dataUrl} alt="Printer webcam snapshot" />
              ) : (
                <p className="muted small">{webcam.error ?? 'Loading the webcam picture…'}</p>
              )}
              {webcam.dataUrl && webcam.error && <div className="print-result err">{webcam.error}</div>}
            </div>
          )}

          <SpoolPanel printer={activePrinter} />

          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">History</span>
              <label className="print-price">
                <span className="muted small">Filament</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={filamentPricePerKg}
                  title="Filament price per kilogram"
                  onChange={(e) => {
                    if (e.target.value.trim() === '') return;
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setFilamentPricePerKg(v);
                  }}
                />
                <span className="muted small">per kg</span>
              </label>
              {printHistory.length > 0 && (
                <button className="btn small" onClick={clearPrintHistory}>
                  Clear
                </button>
              )}
            </div>
            {printHistory.length > 0 && (
              <p className="muted small">
                {historyStats.successRate !== null ? `Success ${Math.round(historyStats.successRate * 100)} % · ` : ''}
                {historyStats.completed} finished, {historyStats.error} failed, {historyStats.cancelled} stopped
                {historyStats.grams !== null ? ` · ${historyStats.grams.toFixed(1)} g` : ''}
                {historyStats.cost !== null ? ` · $${historyStats.cost.toFixed(2)}` : ''}
                {historyStats.timeSec > 0 ? ` · ${formatDuration(historyStats.timeSec)}` : ''}
              </p>
            )}
            {printHistory.length === 0 ? (
              <p className="muted small">No prints yet. The newest 200 jobs stay here.</p>
            ) : (
              <div className="history-list">
                {printHistory.map((j) => (
                  <div key={j.id} className="history-row job-row">
                    <span className={`history-state ${j.state}`}>{JOB_LABEL[j.state]}</span>
                    <span className="history-name" title={j.fileName}>
                      {j.fileName}
                    </span>
                    <span
                      className="muted small"
                      title={`${j.printerName}${j.spoolDeducted && j.spoolId ? ` · Spoolman spool #${j.spoolId}` : ''}`}
                    >
                      {j.printerName}
                      {j.spoolDeducted && j.spoolId ? ` · Spoolman #${j.spoolId}` : ''}
                    </span>
                    <span className="muted small">{new Date(j.startedAt).toLocaleString()}</span>
                    <span className="muted small">
                      {j.grams !== null ? `${(j.usedGrams ?? j.grams).toFixed(1)} g` : '—'}
                      {j.cost !== null ? ` · $${j.cost.toFixed(2)}` : ''}
                    </span>
                    {j.fileId ? (
                      <button className="btn small" disabled={busy} onClick={() => void retryPrint(j.id)}>
                        Retry
                      </button>
                    ) : (
                      <span className="muted small">No saved G-code</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
