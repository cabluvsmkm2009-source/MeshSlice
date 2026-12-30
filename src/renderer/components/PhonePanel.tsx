import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { qrCode, qrPath } from '../../core/qr';

/** Turn the phone view on, and show the code that opens it. */
export function PhonePanel() {
  const phone = useStore((s) => s.phone);
  const loadPhone = useStore((s) => s.loadPhone);
  const setPhone = useStore((s) => s.setPhone);
  const newPhoneLink = useStore((s) => s.newPhoneLink);
  const [pick, setPick] = useState(0);
  useEffect(() => void loadPhone(), [loadPhone]);
  const link = phone?.links[pick] ?? phone?.links[0] ?? '';
  const code = useMemo(() => (link ? qrCode(link) : null), [link]);
  if (!phone) return null;
  return (
    <div className="print-section phone-panel">
      <div className="print-section-head">
        <span className="print-section-title">Phone view</span>
        <label className="small">
          <input type="checkbox" checked={phone.on} onChange={(e) => void setPhone(e.target.checked)} /> On
        </label>
      </div>
      <p className="muted small">
        See progress and the camera on your phone, and pause or stop a print. The phone must be on the same network, and MeshSlice Studio
        must be running on this computer.
      </p>
      {phone.error && <div className="print-result err">{phone.error}</div>}
      {phone.on && link && (
        <div className="phone-link">
          {code && (
            <svg viewBox={`-4 -4 ${code.length + 8} ${code.length + 8}`} role="img" aria-label="QR code with the phone link">
              <rect x={-4} y={-4} width={code.length + 8} height={code.length + 8} fill="#fff" />
              <path d={qrPath(code)} fill="#000" shapeRendering="crispEdges" />
            </svg>
          )}
          <div>
            <p className="small">Scan this code with the phone camera, or open the link:</p>
            <p className="small phone-url">{link}</p>
            {phone.links.length > 1 && (
              <label className="small">
                Network address:{' '}
                <select value={pick} onChange={(e) => setPick(Number(e.target.value))}>
                  {phone.links.map((l, i) => (
                    <option key={l} value={i}>
                      {new URL(l).hostname}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="muted small">
              Anyone on your network with this link can pause and stop your prints. The connection is not encrypted, so use it only on a
              network you trust.
            </p>
            <button className="btn small" onClick={() => void newPhoneLink()}>
              Make a new link and block the old one
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
