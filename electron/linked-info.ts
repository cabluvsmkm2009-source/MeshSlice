// What a linked service (Obico, Spoolman) said last. The status of a printer must not wait for one that is slow.

interface Slot {
  last?: unknown;
  running?: Promise<void>;
}
const slots = new Map<string, Slot>();
/** Printer settings change rarely, so this only limits very old answers. */
const MAX_SLOTS = 100;

/**
 * Ask the service and wait for a moment. When the answer is not there yet, give the last one, or nothing at first;
 * the new answer is there for the next look. A service that is still busy is not asked again.
 */
export async function linkedInfo<T>(key: string, ask: () => Promise<T>, waitMs: number): Promise<T | undefined> {
  let slot = slots.get(key);
  if (!slot) {
    if (slots.size >= MAX_SLOTS) slots.clear();
    slot = {};
    slots.set(key, slot);
  }
  const own = slot;
  own.running ??= ask()
    .then((answer) => {
      own.last = answer;
    })
    .finally(() => {
      own.running = undefined;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([own.running, new Promise((done) => (timer = setTimeout(done, waitMs)))]).finally(() => clearTimeout(timer));
  return own.last as T | undefined;
}
