import { useState } from 'react';
import { dueTasks, hoursLeft, newCare } from '../../../core/maintenance';
import type { PrinterConfig } from '../../../shared/api';
import { Icon } from '../../icons';
import { useStore } from '../../store';
import { NumberInput } from '../NumberInput';

/** Maintenance of one printer: what is due, when the rest is due, and the hours between two times. */
export function CareList({ printer }: { printer: PrinterConfig }) {
  const saved = useStore((s) => s.care[printer.id]);
  const setCare = useStore((s) => s.setCare);
  const [name, setName] = useState('');
  const care = saved ?? newCare();
  const due = dueTasks(care);
  const change = (id: string, patch: { every?: number; doneAt?: number }) =>
    setCare(printer.id, (old) => ({ ...old, tasks: old.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const add = () => {
    if (!name.trim()) return;
    setCare(printer.id, (old) => ({
      ...old,
      tasks: [...old.tasks, { id: `own-${Date.now()}`, name: name.trim().slice(0, 80), every: 100, doneAt: old.hours }],
    }));
    setName('');
  };
  return (
    <details className="care">
      <summary className="small">Maintenance{due.length > 0 && <span className="care-due"> · {due.length} due</span>}</summary>
      <p className="muted small">{care.hours.toFixed(1)} print hours counted. The manual of your printer knows the right times.</p>
      <ul className="care-list">
        {care.tasks.map((t) => {
          const left = hoursLeft(care, t);
          return (
            <li key={t.id}>
              <span className="care-name">
                {t.name}
                <span className={`small ${left <= 0 ? 'care-due' : 'muted'}`}>
                  {left <= 0 ? 'Due now' : `In ${Math.ceil(left)} print hours`}
                </span>
              </span>
              <label className="small muted">
                every{' '}
                <NumberInput
                  min={1}
                  max={10000}
                  step={5}
                  value={t.every}
                  label={`Print hours between: ${t.name}`}
                  onChange={(every) => change(t.id, { every })}
                />{' '}
                h
              </label>
              <button className="btn small" onClick={() => change(t.id, { doneAt: care.hours })}>
                Done
              </button>
              <button
                className="icon-btn"
                title="Remove this reminder"
                aria-label={`Remove: ${t.name}`}
                onClick={() => setCare(printer.id, (old) => ({ ...old, tasks: old.tasks.filter((x) => x.id !== t.id) }))}
              >
                <Icon name="trash" />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="print-actions">
        <input
          type="text"
          value={name}
          placeholder="Another reminder"
          aria-label="Another reminder"
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn small" onClick={add} disabled={!name.trim()}>
          Add
        </button>
      </div>
    </details>
  );
}
