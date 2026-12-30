import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { searchPrinters } from '../../core/orcaCatalog';
import { Select } from './right-panel/controls';

/** Find a printer in OrcaSlicer's own list, then pick its quality (process) and filament profile. */
export function OrcaProfilePicker() {
  const machine = useStore((s) => s.settings.orcaMachine);
  const process = useStore((s) => s.settings.orcaProcess);
  const filament = useStore((s) => s.settings.orcaFilament);
  const printers = useStore((s) => s.orcaPrinters);
  const options = useStore((s) => s.orcaOptions);
  const loading = useStore((s) => s.orcaBusy);
  const error = useStore((s) => s.orcaError);
  const loadPrinters = useStore((s) => s.loadOrcaPrinters);
  const loadOptions = useStore((s) => s.loadOrcaOptions);
  const pickPrinter = useStore((s) => s.pickOrcaPrinter);
  const pickProcess = useStore((s) => s.pickOrcaProcess);
  const pickFilament = useStore((s) => s.pickOrcaFilament);
  const clear = useStore((s) => s.clearOrcaProfile);
  const [query, setQuery] = useState('');

  // The lists of a printer picked in an earlier session load when they are needed.
  useEffect(() => {
    if (machine && !options) void loadOptions();
  }, [machine, options, loadOptions]);

  const hits = printers && query.trim() ? searchPrinters(printers, query, 8) : [];
  const withCurrent = (list: string[], cur: string) => (cur && !list.includes(cur) ? [cur, ...list] : list);
  const toOptions = (list: string[]) => list.map((n) => ({ id: n, label: n }));

  return (
    <div className="stack orca-profiles">
      {machine && (
        <div className="orca-picked">
          <span>{machine}</span>
          <button className="btn small" onClick={clear} disabled={loading} title="Slice with MeshSlice's own printer settings instead">
            Remove
          </button>
        </div>
      )}
      <input
        type="search"
        className="printer-search"
        placeholder={machine ? 'Change printer…' : 'Find your printer, for example ender 3 v2'}
        aria-label="Find OrcaSlicer printer"
        value={query}
        onFocus={() => void loadPrinters()}
        onChange={(e) => {
          setQuery(e.target.value);
          void loadPrinters();
        }}
      />
      {printers && query.trim() && hits.length === 0 && <p className="muted small">No printer matches “{query.trim()}”.</p>}
      {hits.length > 0 && (
        <div className="orca-hits" role="listbox" aria-label="Printers">
          {hits.map((p) => (
            <button
              key={`${p.vendor}/${p.name}`}
              className="orca-hit"
              role="option"
              aria-selected={p.name === machine}
              onClick={() => {
                setQuery('');
                void pickPrinter(p);
              }}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      {machine && options && (
        <>
          <Select
            label="Quality"
            value={process}
            options={toOptions(withCurrent(options.processes, process))}
            onChange={(v) => void pickProcess(v)}
          />
          <Select
            label="Filament"
            value={filament}
            options={toOptions(withCurrent(options.filaments, filament))}
            onChange={(v) => void pickFilament(v)}
          />
        </>
      )}
      {loading && <p className="muted small">Loading OrcaSlicer profiles…</p>}
      {error && <p className="error-text small">{error}</p>}
    </div>
  );
}
