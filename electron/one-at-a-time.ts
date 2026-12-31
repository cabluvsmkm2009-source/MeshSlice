// Work on one file that must not overlap, for example a list that is read, changed and written back.
/** Runs what it gets one after the other, in the order of the calls. A failure goes to its own caller only. */
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const run = last.then(work);
    last = run.catch(() => undefined);
    return run;
  };
}
