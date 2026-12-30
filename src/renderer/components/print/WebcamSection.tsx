// The camera of the printer in the Print window: a live stream when there is one, and snapshots.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PrinterConfig } from '../../../shared/api';
import { useStore } from '../../store';

const LIVE_LOAD_TIMEOUT_MS = 8000;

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

export function WebcamSection({ printer }: { printer: PrinterConfig }) {
  const [webcam, setWebcam] = useState<{ dataUrl: string | null; error: string | null }>({
    dataUrl: null,
    error: null,
  });
  const [liveError, setLiveError] = useState<'failed' | 'timeout' | null>(null);
  const [liveReady, setLiveReady] = useState(false);
  const [liveNonce, setLiveNonce] = useState(0);
  const webcamBusy = useRef(false);
  const webcamSeq = useRef(0);

  // A new printer, address or webcam URL starts a fresh picture.
  const liveStream = streamUrlFor(printer);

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
    void loadWebcam();
    // A live MJPEG stream is the main view; keep a slow snapshot fallback. Without a stream, refresh every 2 seconds.
    const streamOn = !!String(printer.webcamStreamUrl ?? '').trim();
    const timer = window.setInterval(() => void loadWebcam(), streamOn ? 15000 : 2000);
    return () => {
      webcamSeq.current += 1;
      window.clearInterval(timer);
    };
  }, [loadWebcam, printer]);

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

  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">Webcam · {printer.name}</span>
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
  );
}
