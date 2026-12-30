import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from '../../store';
import { SLICER_NAMES, slicerPercent } from '../../../shared/slicer';
import { settingMatches } from '../../settings-search';
import type { ExternalEngine } from '../../../core/types';

/** The text in the settings search box ('' when it is empty). */
export const SettingsQuery = createContext('');
const GroupTitle = createContext('');

/** Whether a setting shows: always, or while searching only when it matches. */
function useShown(label: string): boolean {
  return settingMatches(useContext(SettingsQuery), label, useContext(GroupTitle));
}

/** A setting without one of the controls below. The search finds it by this name. */
export function Findable(props: { name: string; children: ReactNode }): ReactNode {
  return useShown(props.name) ? props.children : null;
}

export function Num(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}) {
  const { label, value, onChange, min, max, step, unit } = props;
  if (!useShown(label)) return null;
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="field-input">
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step ?? 1}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v)) return;
            let clamped = v;
            if (min !== undefined) clamped = Math.max(min, clamped);
            if (max !== undefined) clamped = Math.min(max, clamped);
            onChange(clamped);
          }}
        />
        {unit && <span className="unit">{unit}</span>}
      </span>
    </label>
  );
}

export function Select<T extends string>(props: {
  label: string;
  value: T;
  options: { id: T; label: string; group?: string }[];
  onChange: (v: T) => void;
}) {
  if (!useShown(props.label)) return null;
  // Options with the same group name share one group in the list; options without a group stay at the top.
  const groups = new Map<string, { id: T; label: string }[]>();
  const option = (o: { id: T; label: string }) => (
    <option key={o.id} value={o.id}>
      {o.label}
    </option>
  );
  for (const o of props.options) {
    const key = o.group ?? '';
    const list = groups.get(key);
    if (list) list.push({ id: o.id, label: o.label });
    else groups.set(key, [{ id: o.id, label: o.label }]);
  }
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      <span className="field-input">
        <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
          {Array.from(groups.entries()).map(([name, items]) =>
            name ? (
              <optgroup key={name} label={name}>
                {items.map(option)}
              </optgroup>
            ) : (
              items.map(option)
            ),
          )}
        </select>
      </span>
    </label>
  );
}

export function Check(props: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  if (!useShown(props.label)) return null;
  return (
    <label className="field check">
      <span className="field-label">{props.label}</span>
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
    </label>
  );
}

// One settings group: shown only while its tile is open.
export function Group(props: { title: string; active: boolean; children: ReactNode }): ReactNode {
  const searching = useContext(SettingsQuery).trim() !== '';
  if (!props.active && !searching) return null;
  return (
    <GroupTitle.Provider value={props.title}>
      <div
        className="tool-settings right-group"
        role="region"
        aria-label={props.title.endsWith('settings') ? props.title : `${props.title} settings`}
      >
        <div className="tool-settings-head">
          <span className="tool-settings-title">{props.title}</span>
        </div>
        {props.children}
      </div>
    </GroupTitle.Provider>
  );
}

/** One-time download of an external slicer into the MeshSlice data folder. */
export function SlicerDownload(props: { engine: ExternalEngine; busy: boolean }) {
  const { engine, busy } = props;
  const downloads = useStore((st) => st.slicerDownloads);
  const progress = useStore((st) => st.slicerProgress);
  const download = useStore((st) => st.downloadSlicer);
  const info = downloads.find((d) => d.engine === engine);
  if (!info) return null;
  const label = SLICER_NAMES[engine];
  if (!info.available) {
    return <p className="muted small">No automatic download of {label} is available for this system.</p>;
  }
  let text = info.installed ? `Use downloaded ${label}` : `Download ${label} (${Math.round(info.sizeBytes / 1e6)} MB)`;
  if (progress?.engine === engine) {
    if (progress.phase === 'unpack') {
      text = 'Unpacking\u2026';
    } else {
      text = `Downloading\u2026 ${slicerPercent(progress)}%`;
    }
  }
  return (
    <>
      <button className="btn" onClick={() => download(engine)} disabled={busy}>
        {text}
      </button>
      <p className="muted small">
        {info.installed
          ? `${label} ${info.version} is already in the MeshSlice data folder. This button selects it.`
          : `MeshSlice Studio downloads ${label} ${info.version} once into its own data folder and sets the program path. You need internet for this.`}
      </p>
    </>
  );
}
