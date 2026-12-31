import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { QrPicture } from './PhoneAlertsPanel';

/** Tailscale gives its devices addresses from 100.64.0.0 to 100.127.255.255. */
function isTailscale(link: string): boolean {
  const [a, b] = new URL(link).hostname.split('.').map(Number);
  return a === 100 && b >= 64 && b < 128;
}

/** Turn the phone view on, and show the code that opens it. */
export function PhonePanel() {
  const phone = useStore((s) => s.phone);
  const loadPhone = useStore((s) => s.loadPhone);
  const setPhone = useStore((s) => s.setPhone);
  const setPhoneLan = useStore((s) => s.setPhoneLan);
  const newPhoneLink = useStore((s) => s.newPhoneLink);
  const [pick, setPick] = useState(0);
  const [confirmingLan, setConfirmingLan] = useState(false);
  useEffect(() => void loadPhone(), [loadPhone]);
  const link = phone?.links[pick] ?? phone?.links[0] ?? '';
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
        See progress and the camera on your phone, and pause or stop a print. Phone view uses Tailscale by default: a free private network
        for your own devices. Install Tailscale on this computer and on your phone, sign in on both, and scan the code. Tailscale encrypts
        the connection and works at home and away. MeshSlice Studio must be running on this computer. To use the home network instead, click
        Allow unencrypted link on this network.
      </p>
      {phone.error && <div className="print-result err">{phone.error}</div>}
      {phone.on && !phone.lanAllowed && (
        <div className="print-result err">
          {confirmingLan ? (
            <>
              <p role="alert" className="small">
                Anyone on this network with the link can pause and stop your prints. The connection is not encrypted.
              </p>
              <button
                className="btn small"
                onClick={() => {
                  setConfirmingLan(false);
                  void setPhoneLan(true);
                }}
              >
                Allow unencrypted link on this network
              </button>{' '}
              <button className="btn small" onClick={() => setConfirmingLan(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button className="btn small" onClick={() => setConfirmingLan(true)}>
              Allow unencrypted link on this network
            </button>
          )}
        </div>
      )}
      {phone.on && phone.lanAllowed && (
        <div className="print-result err">
          <p className="small">
            Anyone on your network with this link can pause and stop your prints. The connection is not encrypted, so use it only on a
            network you trust.
          </p>
          <button className="btn small" onClick={() => void setPhoneLan(false)}>
            Use Tailscale only
          </button>
        </div>
      )}
      {phone.on && link && (
        <div className="phone-link">
          <QrPicture text={link} label="QR code with the phone link" />
          <div>
            <p className="small">Scan this code with the phone camera, or open the link:</p>
            <p className="small phone-url">{link}</p>
            {phone.links.length > 1 && (
              <label className="small">
                Network address:{' '}
                <select value={pick} onChange={(e) => setPick(Number(e.target.value))}>
                  {phone.links.map((l, i) => (
                    <option key={l} value={i}>
                      {new URL(l).hostname} ({isTailscale(l) ? 'Tailscale, encrypted' : 'home network, not encrypted'})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isTailscale(link) && (
              <p className="muted small">
                This link works anywhere, on phones signed in to your Tailscale network. Tailscale encrypts the connection. Anyone there
                with this link can pause and stop your prints.
              </p>
            )}
            {!phone.links.some(isTailscale) && (
              <p className="muted small">
                For an encrypted link that works at home and away, install Tailscale on this computer and on your phone, sign in on both,
                and open this page again.
              </p>
            )}
            <button className="btn small" onClick={() => void newPhoneLink()}>
              Make a new link and block the old one
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
