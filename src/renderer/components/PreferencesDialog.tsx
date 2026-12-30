import { useStore } from '../store';
import { THEMES, type Theme } from '../theme';
import { Modal } from './Modal';
import { NumberInput } from './NumberInput';

/** How the window looks and feels. These are kept on this computer and are not part of a project. */
export function PreferencesDialog({ onClose }: { onClose: () => void }) {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const gizmoSpeed = useStore((s) => s.gizmoSpeed);
  const setGizmoSpeed = useStore((s) => s.setGizmoSpeed);
  return (
    <Modal title="Preferences" label="Preferences" className="narrow" onClose={onClose}>
      <label className="field">
        <span className="field-label">Window colors</span>
        <span className="field-input">
          <select className="theme-select" value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            {THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label className="field">
        <span className="field-label">Drag speed</span>
        <span className="field-input">
          <NumberInput min={0.1} max={10} step={0.25} value={gizmoSpeed} onChange={setGizmoSpeed} />
        </span>
      </label>
      <p className="muted small">Drag speed is for the arrows on a model: 1 is normal, below 1 is finer, above 1 is faster.</p>
    </Modal>
  );
}
