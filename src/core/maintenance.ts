// Maintenance reminders: how long each printer has printed, and which jobs on it are due.

export interface MaintenanceTask {
  id: string;
  name: string;
  /** Print hours between two times. */
  every: number;
  /** Print hours of the printer when it was last done. */
  doneAt: number;
}

export interface PrinterCare {
  /** Print hours that MeshSlice Studio has seen. */
  hours: number;
  tasks: MaintenanceTask[];
}

/** Something to start from. The right hours depend on the printer, so each one can be changed. */
export const FIRST_TASKS: { name: string; every: number }[] = [
  { name: 'Clean the bed', every: 25 },
  { name: 'Clean and grease the rails and screws', every: 200 },
  { name: 'Check the belts', every: 200 },
  { name: 'Check the nozzle for wear', every: 400 },
];

export function newCare(): PrinterCare {
  return { hours: 0, tasks: FIRST_TASKS.map((t, i) => ({ ...t, id: `first-${i}`, doneAt: 0 })) };
}

/** Print hours until the task is due. Zero or less: due now. */
export const hoursLeft = (care: PrinterCare, task: MaintenanceTask): number => task.doneAt + task.every - care.hours;

export const dueTasks = (care: PrinterCare | undefined): MaintenanceTask[] => care?.tasks.filter((t) => hoursLeft(care, t) <= 0) ?? [];

/** Add the time of one print, and say which tasks it made due. */
export function addPrintTime(care: PrinterCare, ms: number): { care: PrinterCare; nowDue: MaintenanceTask[] } {
  if (!Number.isFinite(ms) || ms <= 0) return { care, nowDue: [] };
  const before = new Set(dueTasks(care).map((t) => t.id));
  const next = { ...care, hours: care.hours + ms / 3_600_000 };
  return { care: next, nowDue: dueTasks(next).filter((t) => !before.has(t.id)) };
}

export function cleanCare(raw: unknown): Record<string, PrinterCare> {
  const out: Record<string, PrinterCare> = {};
  if (!raw || typeof raw !== 'object') return out;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  for (const [id, value] of Object.entries(raw)) {
    const v = value as Partial<PrinterCare> | null;
    if (!v || !Array.isArray(v.tasks)) continue;
    const tasks = v.tasks
      .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string' && num(t.every) > 0)
      .slice(0, 30)
      .map((t) => ({ id: t.id, name: t.name.slice(0, 80), every: num(t.every), doneAt: num(t.doneAt) }));
    out[id] = { hours: num(v.hours), tasks };
  }
  return out;
}
