import { useEffect, useMemo, useState } from 'react';
import { qrCode, qrPath } from '../../core/qr';
import { useStore } from '../store';

export function QrPicture({ text, label }: { text: string; label: string }) {
  const code = useMemo(() => qrCode(text), [text]);
  if (!code) return null;
  return (
    <svg viewBox={`-4 -4 ${code.length + 8} ${code.length + 8}`} role="img" aria-label={label}>
      <rect x={-4} y={-4} width={code.length + 8} height={code.length + 8} fill="#fff" />
      <path d={qrPath(code)} fill="#000" shapeRendering="crispEdges" />
    </svg>
  );
}

/** Alerts on the phone when a print ends or a printer needs somebody. */
export function PhoneAlertsPanel() {
  const alerts = useStore((s) => s.phoneAlerts);
  const load = useStore((s) => s.loadPhoneAlerts);
  const change = useStore((s) => s.setPhoneAlerts);
  const test = useStore((s) => s.testPhoneAlert);
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => void load(), [load]);
  if (!alerts) return null;
  const link = `${alerts.server}/${alerts.topic}`;
  return (
    <div className="print-section phone-panel">
      <div className="print-section-head">
        <span className="print-section-title">Phone alerts</span>
        <label className="small">
          <input type="checkbox" checked={alerts.on} onChange={(e) => void change({ on: e.target.checked })} /> On
        </label>
      </div>
      <p className="muted small">
        Get an alert on your phone when a print ends, fails or stops, or when maintenance is due. The alerts go through ntfy, a free app for
        iPhone and Android. They go to the server below, so they leave your network.
      </p>
      {alerts.on && (
        <>
          <div className="phone-link">
            <QrPicture text={link} label="QR code with the alert topic" />
            <div>
              <p className="small">In the ntfy app, add this topic. The code opens the same topic in a browser:</p>
              <p className="small phone-url">{alerts.topic}</p>
              <p className="muted small">Anyone who knows the topic can read the alerts, so keep it to yourself.</p>
              <button className="btn small" onClick={() => void test()}>
                Send a test alert
              </button>
            </div>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={alerts.details} onChange={(e) => void change({ details: e.target.checked })} />
            <span>Put the printer, file name and reason in the alert</span>
          </label>
          <label className="field">
            <span className="field-label">Alert server</span>
            <span className="field-input">
              <input
                type="text"
                value={server ?? alerts.server}
                onChange={(e) => setServer(e.target.value)}
                onBlur={() => {
                  if (server !== null && server !== alerts.server) void change({ server });
                  setServer(null);
                }}
              />
            </span>
          </label>
        </>
      )}
    </div>
  );
}
