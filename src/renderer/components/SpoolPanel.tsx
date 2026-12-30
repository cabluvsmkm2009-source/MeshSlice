import { ask } from '../ask';
import { useState } from 'react';
import { useStore } from '../store';
import type { PrinterConfig } from '../../shared/api';
import type { Spool } from '../../core/spools';

const EMPTY = { name: '', material: 'PLA', color: '#4f8cff', total: '1000', left: '1000' };

/** Spool list, and the spool that sits in the selected printer. */
export function SpoolPanel({ printer }: { printer: PrinterConfig | null }) {
  const spools = useStore((s) => s.spools);
  const printers = useStore((s) => s.printers);
  const slots = useStore((s) => (printer ? s.printerStatuses[printer.id]?.slots : undefined));
  const saveSpool = useStore((s) => s.saveSpool);
  const deleteSpool = useStore((s) => s.deleteSpool);
  const setPrinterSpool = useStore((s) => s.setPrinterSpool);
  const [form, setForm] = useState<(typeof EMPTY & { id: string }) | null>(null);
  const num = (v: string) => Number(v.trim().replace(',', '.') || NaN);

  const save = () => {
    if (!form) return;
    const spool: Spool = {
      id: form.id || `spool_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: form.name,
      material: form.material,
      colorHex: form.color,
      totalGrams: num(form.total),
      remainingGrams: num(form.left),
    };
    if (saveSpool(spool)) setForm(null);
  };
  const edit = (s: Spool) =>
    setForm({
      id: s.id,
      name: s.name,
      material: s.material,
      color: s.colorHex ? `#${s.colorHex}` : EMPTY.color,
      total: String(s.totalGrams),
      left: String(s.remainingGrams),
    });

  return (
    <div className="print-section spool-panel">
      <div className="print-section-head">
        <span className="print-section-title">Filament spools</span>
        <button className="btn small" onClick={() => setForm({ ...EMPTY, id: '' })}>
          Add spool
        </button>
      </div>
      {printer &&
        (printer.spoolmanSpoolId?.trim() ? (
          <p className="muted small">{printer.name} uses a Spoolman spool, so MeshSlice Studio counts filament there.</p>
        ) : (
          <label className="small">
            Spool in {printer.name}:{' '}
            <select value={printer.spoolId ?? ''} onChange={(e) => setPrinterSpool(printer.id, e.target.value)}>
              <option value="">Not tracked</option>
              {spools.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.material} ({s.remainingGrams.toFixed(0)} g left)
                </option>
              ))}
            </select>
          </label>
        ))}
      <p className="muted small">
        Each print started from MeshSlice Studio is subtracted when it ends. For a stopped print the amount is an estimate from its
        progress. A print with several filaments counts on this one spool.
      </p>
      {slots && slots.length > 0 && (
        <div className="spoolman-line small">
          <span className="muted">AMS</span>
          {slots.map((s) => (
            <span key={s.slot} className="spoolman-line">
              {s.colorHex && <span className="spool-dot" style={{ background: `#${s.colorHex}` }} />}
              {s.slot + 1}: {s.material}
              {s.leftPercent !== null ? `, ${s.leftPercent} % left` : ''}
            </span>
          ))}
        </div>
      )}
      {form && (
        <div className="print-form">
          {(
            [
              ['Spool name', 'name', 'Black PLA'],
              ['Material', 'material', 'PLA'],
              ['Full spool (g)', 'total', '1000'],
              ['Filament left (g)', 'left', '1000'],
            ] as const
          ).map(([label, key, hint]) => (
            <div className="field" key={key}>
              <span className="field-label">{label}</span>
              <div className="field-input">
                <input type="text" value={form[key]} placeholder={hint} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
              </div>
            </div>
          ))}
          <div className="field">
            <span className="field-label">Color</span>
            <input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />
          </div>
          <div className="field wide">
            <div className="print-actions">
              <button className="btn primary small" onClick={save}>
                Save spool
              </button>
              <button className="btn small" onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {spools.length > 0 && (
        <div className="history-list">
          {spools.map((s) => (
            <div key={s.id} className="history-row spool-row">
              <span className="spool-dot" style={{ background: s.colorHex ? `#${s.colorHex}` : 'transparent' }} />
              <span className="history-name" title={s.name}>
                {s.name} <span className="muted">{s.material}</span>
              </span>
              <span className="muted small">{printers.find((p) => p.spoolId === s.id)?.name ?? ''}</span>
              <span className="small">
                {s.remainingGrams.toFixed(0)} of {s.totalGrams.toFixed(0)} g
              </span>
              <button className="btn small" onClick={() => edit(s)}>
                Edit
              </button>
              <button
                className="btn small"
                onClick={async () => {
                  if (
                    await ask({
                      title: 'Delete the spool?',
                      text: `"${s.name}" is removed from the list.`,
                      action: 'Delete spool',
                      danger: true,
                    })
                  )
                    deleteSpool(s.id);
                }}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
