// Links of a printer to other services in the printer form: Obico and Spoolman.
import { useState } from 'react';
import type { ObicoPrinterSummary, SpoolmanSpoolSummary } from '../../../shared/api';
import { useStore } from '../../store';

export interface ServiceLinkValues {
  obicoUrl: string;
  obicoToken: string;
  obicoPrinterId: string;
  spoolmanUrl: string;
  spoolmanSpoolId: string;
}

interface Props {
  value: ServiceLinkValues;
  onChange: (patch: Partial<ServiceLinkValues>) => void;
}

/** What is wrong with the links, or null. */
export function linksProblem(v: ServiceLinkValues): string | null {
  if (v.obicoToken.trim() && !v.obicoPrinterId.trim()) return 'Pick an Obico printer from the list, or clear the Obico token.';
  if (!v.obicoToken.trim() && v.obicoPrinterId.trim()) return 'Add the Obico API token, or set the Obico printer to Not linked.';
  if (v.spoolmanUrl.trim() && !v.spoolmanSpoolId.trim())
    return 'Pick a Spoolman spool from the list, or clear the Spoolman server address.';
  return null;
}

/** `onPicked` gets the name of the Obico printer that was picked. */
export function ObicoFields({ value, onChange, onPicked }: Props & { onPicked: (name: string) => void }) {
  const obicoPrinters = useStore((s) => s.obicoPrinters);
  const { obicoUrl, obicoToken, obicoPrinterId } = value;
  const [list, setList] = useState<ObicoPrinterSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadObico = async () => {
    setError(null);
    if (!obicoToken.trim()) {
      setError('Add the Obico API token first.');
      return;
    }
    setLoading(true);
    const res = await obicoPrinters(obicoUrl.trim(), obicoToken.trim());
    setLoading(false);
    if (!res.ok) {
      setError(res.error ?? 'Obico did not answer.');
      return;
    }
    const found = res.printers ?? [];
    setList(found);
    if (found.length === 0) setError('This Obico account has no printers yet. Add the printer in Obico first.');
    else if (obicoPrinterId.trim() && !found.some((p) => p.id === obicoPrinterId.trim()))
      setError('The linked printer is not in this Obico account. Pick the printer again.');
  };

  return (
    <>
      <div className="field wide">
        <span className="field-label">Obico (optional)</span>
        <span className="muted small">
          Link the printer to Obico to see its AI failure detection in the Status box. The printer needs the Obico plugin for OctoPrint or
          the obico agent for Klipper. Leave the token empty to skip Obico.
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
              onChange({ obicoUrl: e.target.value, obicoPrinterId: '' });
              setList([]);
              setError(null);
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
              onChange({ obicoToken: e.target.value, obicoPrinterId: '' });
              setList([]);
              setError(null);
            }}
          />
        </div>
      </div>
      <div className="field wide">
        <span className="field-label">Obico printer</span>
        <div className="print-actions">
          <button className="btn small" disabled={loading} onClick={() => void loadObico()}>
            {loading ? 'Loading…' : 'Load printers'}
          </button>
          <select
            value={obicoPrinterId}
            onChange={(e) => {
              const id = e.target.value;
              onChange({ obicoPrinterId: id });
              const picked = list.find((p) => p.id === id);
              if (picked) onPicked(picked.name);
            }}
          >
            <option value="">Not linked</option>
            {obicoPrinterId.trim() && !list.some((p) => p.id === obicoPrinterId.trim()) && (
              <option value={obicoPrinterId.trim()}>Linked printer ({obicoPrinterId.trim()})</option>
            )}
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.agentConnected ? '' : ' (plugin not connected)'}
              </option>
            ))}
          </select>
        </div>
        {error && <div className="print-result err">{error}</div>}
      </div>
    </>
  );
}

export function SpoolmanFields({ value, onChange }: Props) {
  const spoolmanSpools = useStore((s) => s.spoolmanSpools);
  const { spoolmanUrl, spoolmanSpoolId } = value;
  const [list, setList] = useState<SpoolmanSpoolSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSpools = async () => {
    setError(null);
    setLoading(true);
    const res = await spoolmanSpools(spoolmanUrl.trim());
    setLoading(false);
    if (!res.ok) {
      setError(res.error ?? 'Spoolman did not answer.');
      return;
    }
    const found = res.spools ?? [];
    setList(found);
    if (found.length === 0) setError('Spoolman has no spools yet. Add the spool in Spoolman first.');
    else if (spoolmanSpoolId.trim() && !found.some((s) => s.id === spoolmanSpoolId.trim()))
      setError('The linked spool is not in this Spoolman server. Pick the spool again.');
  };

  return (
    <>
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
              onChange({ spoolmanUrl: e.target.value, spoolmanSpoolId: '' });
              setList([]);
              setError(null);
            }}
          />
        </div>
      </div>
      <div className="field wide">
        <span className="field-label">Spoolman spool</span>
        <div className="print-actions">
          <button className="btn small" disabled={loading} onClick={() => void loadSpools()}>
            {loading ? 'Loading…' : 'Load spools'}
          </button>
          <select value={spoolmanSpoolId} onChange={(e) => onChange({ spoolmanSpoolId: e.target.value })}>
            <option value="">Not linked</option>
            {spoolmanSpoolId.trim() && !list.some((s) => s.id === spoolmanSpoolId.trim()) && (
              <option value={spoolmanSpoolId.trim()}>Linked spool #{spoolmanSpoolId.trim()}</option>
            )}
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                #{s.id} · {s.name} · {s.remainingWeight !== null ? `${s.remainingWeight.toFixed(0)} g` : 'weight unknown'}
              </option>
            ))}
          </select>
        </div>
        {error && <div className="print-result err">{error}</div>}
      </div>
    </>
  );
}
