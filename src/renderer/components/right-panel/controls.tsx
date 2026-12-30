import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { useStore } from '../../store';
import { NumberInput } from '../NumberInput';
import { SLICER_NAMES, slicerPercent } from '../../../shared/slicer';
import { settingMatches } from '../../settings-search';
import { SETTING_HELP } from '../../setting-help';
import { isChanged, settingsAsPicked } from '../../setting-changes';
import type { ExternalEngine, PrintSettings } from '../../../core/types';

/** The text in the settings search box ('' when it is empty). */
export const SettingsQuery = createContext('');
const GroupTitle = createContext('');

type KeysOf<T> = { [K in keyof PrintSettings]: PrintSettings[K] extends T ? K : never }[keyof PrintSettings];

/** Whether a setting shows: always, or while searching only when it matches. */
function useShown(label: string): boolean {
  return settingMatches(useContext(SettingsQuery), label, useContext(GroupTitle));
}

/** A setting without one of the controls below. The search finds it by this name. */
export function Findable(props: { name: string; children: ReactNode }): ReactNode {
  return useShown(props.name) ? props.children : null;
}

/** One setting: its name, an info button when there is more to say, a reset once it was changed, and its control. */
export function Row(props: {
  label: string;
  k?: keyof PrintSettings;
  help?: string;
  changed?: boolean;
  onReset?: () => void;
  title?: string;
  wide?: boolean;
  children: (id: string) => ReactNode;
}) {
  const { k, label, wide } = props;
  const id = useId();
  const [open, setOpen] = useState(false);
  const setSettings = useStore((st) => st.setSettings);
  const ownChange = useStore((st) => (k ? isChanged(st, k) : false));
  const changed = props.changed ?? ownChange;
  const help = props.help ?? (k && SETTING_HELP[k]);
  if (!useShown(label)) return null;
  const reset = props.onReset ?? (() => k && setSettings({ [k]: settingsAsPicked(useStore.getState())[k] }));
  return (
    <>
      <div className={`field ${wide ? 'col' : ''} ${changed ? 'changed' : ''}`}>
        <span className="field-name">
          <label className="field-label" htmlFor={id} title={props.title}>
            {label}
          </label>
          {help && (
            <button type="button" className="info-btn" aria-label={`About ${label}`} aria-expanded={open} onClick={() => setOpen(!open)}>
              i
            </button>
          )}
          {changed && (
            <button type="button" className="reset-btn" aria-label={`Reset ${label}`} title="Changed. Click to go back." onClick={reset}>
              Reset
            </button>
          )}
        </span>
        {props.children(id)}
      </div>
      {help && open && <p className="muted small field-help">{help}</p>}
    </>
  );
}

/** A number. With `k` it reads and writes that setting by itself. */
export function Num(props: {
  label: string;
  k?: KeysOf<number>;
  value?: number;
  onChange?: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}) {
  const { label, k, min, max, step, unit } = props;
  const own = useStore((st) => (k ? st.settings[k] : 0));
  const setSettings = useStore((st) => st.setSettings);
  return (
    <Row label={label} k={k}>
      {(id) => (
        <span className="field-input">
          <NumberInput
            id={id}
            value={props.value ?? own}
            min={min}
            max={max}
            step={step}
            onChange={props.onChange ?? ((v) => k && setSettings({ [k]: v }))}
          />
          {unit && <span className="unit">{unit}</span>}
        </span>
      )}
    </Row>
  );
}

export function Select<T extends string>(props: {
  label: string;
  k?: keyof PrintSettings;
  value: T;
  options: { id: T; label: string; group?: string }[];
  onChange?: (v: T) => void;
}) {
  const setSettings = useStore((st) => st.setSettings);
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
  const change = props.onChange ?? ((v: T) => props.k && setSettings({ [props.k]: v }));
  return (
    <Row label={props.label} k={props.k}>
      {(id) => (
        <span className="field-input">
          <select id={id} value={props.value} onChange={(e) => change(e.target.value as T)}>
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
      )}
    </Row>
  );
}

export function Check(props: { label: string; k?: KeysOf<boolean>; value?: boolean; onChange?: (v: boolean) => void }) {
  const { k } = props;
  const own = useStore((st) => (k ? st.settings[k] : false));
  const setSettings = useStore((st) => st.setSettings);
  const change = props.onChange ?? ((v: boolean) => k && setSettings({ [k]: v }));
  return (
    <Row label={props.label} k={k}>
      {(id) => <input id={id} type="checkbox" checked={props.value ?? own} onChange={(e) => change(e.target.checked)} />}
    </Row>
  );
}

/** G-code or other text of several lines. */
export function Code(props: { label: string; k: 'startGcode' | 'endGcode' | 'layerChangeGcode'; rows: number; placeholder?: string }) {
  const value = useStore((st) => st.settings[props.k]);
  const setSettings = useStore((st) => st.setSettings);
  return (
    <Row label={props.label} k={props.k} wide>
      {(id) => (
        <textarea
          id={id}
          className="code-area"
          spellCheck={false}
          rows={props.rows}
          placeholder={props.placeholder}
          value={value}
          onChange={(e) => setSettings({ [props.k]: e.target.value })}
        />
      )}
    </Row>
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
