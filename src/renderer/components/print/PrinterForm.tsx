// The form to add or change a printer.
import { ask } from '../../ask';
import { useState } from 'react';
import type { PrinterConfig, PrinterKind } from '../../../shared/api';
import { useStore } from '../../store';
import { KIND_LABEL, PrinterExtras, extrasOf, extrasProblem, extrasToConfig, type PrinterExtraValues } from '../PrinterExtras';
import { linksProblem, ObicoFields, SpoolmanFields, type ServiceLinkValues } from './ServiceLinks';

function printerUid(): string {
  return `printer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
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

/** `editing` is the printer to change; a new one has an empty id. */
export function PrinterForm({ editing, onDone }: { editing: PrinterConfig; onDone: () => void }) {
  const printers = useStore((s) => s.printers);
  const savePrinter = useStore((s) => s.savePrinter);
  const removePrinter = useStore((s) => s.removePrinter);
  const testPrinter = useStore((s) => s.testPrinter);

  const [name, setName] = useState(editing.name);
  const [kind, setKind] = useState<PrinterKind>(editing.kind);
  const [url, setUrl] = useState(editing.url);
  const [apiKey, setApiKey] = useState(editing.apiKey);
  const [webcamUrl, setWebcamUrl] = useState(editing.webcamUrl ?? '');
  const [webcamStreamUrl, setWebcamStreamUrl] = useState(editing.webcamStreamUrl ?? '');
  const [extras, setExtras] = useState<PrinterExtraValues>(() => (editing.id ? extrasOf(editing) : {}));
  const [links, setLinks] = useState<ServiceLinkValues>({
    obicoUrl: editing.obicoUrl ?? '',
    obicoToken: editing.obicoToken ?? '',
    obicoPrinterId: editing.obicoPrinterId ?? '',
    spoolmanUrl: editing.spoolmanUrl ?? '',
    spoolmanSpoolId: editing.spoolmanSpoolId ?? '',
  });
  const changeLinks = (patch: Partial<ServiceLinkValues>) => setLinks((v) => ({ ...v, ...patch }));
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const formConfig = (): PrinterConfig => ({
    id: editing.id || printerUid(),
    name: name.trim() || defaultPrinterName(url.trim()),
    kind,
    url: url.trim(),
    apiKey: apiKey.trim(),
    webcamUrl: webcamUrl.trim(),
    ...(webcamStreamUrl.trim() ? { webcamStreamUrl: webcamStreamUrl.trim() } : {}),
    obicoUrl: links.obicoUrl.trim(),
    obicoToken: links.obicoToken.trim(),
    obicoPrinterId: links.obicoPrinterId.trim(),
    spoolmanUrl: links.spoolmanUrl.trim(),
    spoolmanSpoolId: links.spoolmanSpoolId.trim(),
    // The spool is picked outside this form.
    ...(editing.spoolId ? { spoolId: printers.find((p) => p.id === editing.id)?.spoolId ?? '' } : {}),
    ...extrasToConfig(kind, extras),
  });

  const onSave = () => {
    const problem = !url.trim()
      ? 'Add the printer address, for example http://octopi.local.'
      : (extrasProblem(kind, apiKey, extras) ?? linksProblem(links));
    if (problem) {
      setTestResult({ ok: false, text: problem });
      return;
    }
    savePrinter(formConfig());
    onDone();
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

  const onDelete = async () => {
    if (!editing.id) return;
    if (
      !(await ask({
        title: 'Remove the printer?',
        text: `"${editing.name}" and its connection are removed from MeshSlice Studio.`,
        action: 'Remove printer',
        danger: true,
      }))
    )
      return;
    removePrinter(editing.id);
    onDone();
  };

  return (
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
            <input type="text" value={webcamUrl} placeholder="/webcam/?action=snapshot" onChange={(e) => setWebcamUrl(e.target.value)} />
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
            An MJPEG stream for live view, for example /webcam/?action=stream. The stream loads directly from the camera, so it must not
            need the API key. Leave it empty to use only snapshots.
          </span>
        </div>
        <ObicoFields value={links} onChange={changeLinks} onPicked={(picked) => setName((n) => (n.trim() ? n : picked))} />
        <SpoolmanFields value={links} onChange={changeLinks} />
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
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
      {testResult && <div className={`print-result ${testResult.ok ? 'ok' : 'err'}`}>{testResult.text}</div>}
    </>
  );
}
