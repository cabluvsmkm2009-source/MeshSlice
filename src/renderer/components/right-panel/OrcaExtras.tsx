import { useContext, useEffect } from 'react';
import { useStore } from '../../store';
import { extraKind, extraLabel, extraPart, type SettingsPart } from '../../../core/orcaExtra';
import { NumberInput } from '../NumberInput';
import { Row, SettingsQuery } from './controls';

/** Keep the list of OrcaSlicer's other settings up to date while it can be seen. */
export function useOrcaSettings(): void {
  const query = useContext(SettingsQuery);
  const showAll = useStore((st) => st.showAllSettings);
  const wanted = showAll || query.trim().length > 1;
  const settings = useStore((st) => st.settings);
  const load = useStore((st) => st.loadOrcaSettings);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed setting can change OrcaSlicer's own values.
  useEffect(() => {
    if (!wanted) return;
    const t = setTimeout(() => void load(), 500);
    return () => clearTimeout(t);
  }, [wanted, settings, load]);
}

function Extra({ name, base }: { name: string; base: string }) {
  const own = useStore((st) => st.settings.orcaExtra[name]);
  const setOrcaExtra = useStore((st) => st.setOrcaExtra);
  const value = own ?? base;
  const kind = extraKind(name, base);
  const set = (v: string) => setOrcaExtra(name, v === base ? null : v);
  return (
    <Row
      label={extraLabel(name)}
      title={`OrcaSlicer: ${name}`}
      changed={own !== undefined}
      onReset={() => setOrcaExtra(name, null)}
      wide={kind.kind === 'code' || (kind.kind === 'text' && base.length > 12)}
    >
      {(id) =>
        kind.kind === 'switch' ? (
          <input id={id} type="checkbox" checked={value === '1'} onChange={(e) => set(e.target.checked ? '1' : '0')} />
        ) : kind.kind === 'choice' ? (
          <span className="field-input">
            <select id={id} value={value} onChange={(e) => set(e.target.value)}>
              {kind.options.map((o) => (
                <option key={o} value={o}>
                  {o === '' ? 'Not set' : o.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </span>
        ) : kind.kind === 'code' ? (
          <textarea
            id={id}
            className="code-area"
            spellCheck={false}
            rows={3}
            value={value.replace(/\\n/g, '\n')}
            onChange={(e) => set(e.target.value)}
          />
        ) : (
          <span className="field-input">
            {kind.kind === 'number' && Number.isFinite(Number(value)) ? (
              <NumberInput id={id} value={Number(value)} step={0.1} onChange={(v) => set(String(v))} />
            ) : (
              <input id={id} type="text" value={value} onChange={(e) => set(e.target.value)} />
            )}
          </span>
        )
      }
    </Row>
  );
}

/** The other OrcaSlicer settings of one group: all of them in Advanced or a search, else only the changed ones. */
export function OrcaExtras({ part }: { part: SettingsPart }) {
  const all = useStore((st) => st.orcaSettings);
  const extra = useStore((st) => st.settings.orcaExtra);
  const engine = useStore((st) => st.settings.engine);
  const show = useStore((st) => st.showAllSettings);
  const error = useStore((st) => st.orcaSettingsError);
  const searching = useContext(SettingsQuery).trim() !== '';
  if (engine !== 'orca') {
    return show && !searching ? (
      <p className="muted small">The other settings are OrcaSlicer's. Pick OrcaSlicer as the engine to use them.</p>
    ) : null;
  }
  const list = all ?? {};
  const names = [...new Set([...Object.keys(extra), ...(show || searching ? Object.keys(list) : [])])]
    .filter((k) => extraPart(k) === part)
    .sort((a, b) => a.localeCompare(b));
  return (
    <>
      {names.length > 0 && !searching && (
        <h4 className="extra-head">{show ? 'All other OrcaSlicer settings' : 'Changed OrcaSlicer settings'}</h4>
      )}
      {show && !searching && error && <p className="error-text small">{error}</p>}
      {show && !searching && !all && !error && <p className="muted small">Reading the settings from OrcaSlicer…</p>}
      {names.map((k) => (
        <Extra key={k} name={k} base={list[k] ?? ''} />
      ))}
    </>
  );
}
