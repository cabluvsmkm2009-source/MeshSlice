/**
 * Rules for the coverage report. The whole suite must keep a high total, and
 * important groups and files must not fall behind it.
 */

export type FileCoverage = {
  file: string;
  linesFound: number;
  linesHit: number;
  functionsFound: number;
  functionsHit: number;
};

/** Lowest share of lines and functions for the whole suite. */
const TOTAL_LIMIT = 0.9;
/** Lowest share of lines and functions for UI components. */
const COMPONENT_LINES_LIMIT = 0.5;
const COMPONENT_FUNCTIONS_LIMIT = 0.4;
/** Lowest share of lines and functions for renderer stores. */
const STORE_LINES_LIMIT = 0.65;
const STORE_FUNCTIONS_LIMIT = 0.4;
/** UI components must show up in the report, not only in the total. */
const MIN_COMPONENT_FILES = 25;
/** Files that need their own line floor. */
const FILE_LINE_FLOORS: [string, number][] = [
  ['src/renderer/io.ts', 0.7],
  ['src/renderer/worker-rpc.ts', 0.7],
  ['src/renderer/theme.ts', 0.7],
];

const STORE_PATTERN = /^src\/renderer\/store.*\.ts$/;

function share(hit: number, found: number): number {
  return found === 0 ? 0 : hit / found;
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

function normalizePath(raw: string, root: string | undefined): string {
  let file = raw.replaceAll('\\', '/');
  if (root) {
    const base = root.replaceAll('\\', '/').replace(/\/$/, '');
    if (file.startsWith(`${base}/`)) file = file.slice(base.length + 1);
  }
  return file.replace(/^\.\//, '');
}

/** Read the per-file records from an LCOV report. */
export function parseLcov(text: string, root?: string): FileCoverage[] {
  const files: FileCoverage[] = [];
  let current: FileCoverage | null = null;

  const push = () => {
    if (current) files.push(current);
    current = null;
  };

  for (const line of text.split(/\r?\n/)) {
    if (line === 'end_of_record') {
      push();
      continue;
    }
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon);
    const value = line.slice(colon + 1);
    if (key === 'SF') {
      current = { file: normalizePath(value, root), linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0 };
      continue;
    }
    if (!current) continue;
    if (key === 'LF') current.linesFound = Number(value) || 0;
    else if (key === 'LH') current.linesHit = Number(value) || 0;
    else if (key === 'FNF') current.functionsFound = Number(value) || 0;
    else if (key === 'FNH') current.functionsHit = Number(value) || 0;
  }
  push();
  return files;
}

/** Return a list of coverage failures. An empty list means the report passes. */
export function checkCoverage(files: FileCoverage[]): string[] {
  const errors: string[] = [];

  const sum = (list: FileCoverage[]) =>
    list.reduce(
      (total, item) => ({
        linesFound: total.linesFound + item.linesFound,
        linesHit: total.linesHit + item.linesHit,
        functionsFound: total.functionsFound + item.functionsFound,
        functionsHit: total.functionsHit + item.functionsHit,
      }),
      { linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0 },
    );

  const total = sum(files);
  const totalLines = share(total.linesHit, total.linesFound);
  const totalFunctions = share(total.functionsHit, total.functionsFound);
  if (totalLines < TOTAL_LIMIT) {
    errors.push(`Total line coverage is ${percent(totalLines)}, below the ${percent(TOTAL_LIMIT)} minimum.`);
  }
  if (totalFunctions < TOTAL_LIMIT) {
    errors.push(`Total function coverage is ${percent(totalFunctions)}, below the ${percent(TOTAL_LIMIT)} minimum.`);
  }

  const components = files.filter((item) => item.file.startsWith('src/renderer/components/'));
  const coveredComponents = components.filter((item) => item.linesHit > 0).length;
  if (coveredComponents < MIN_COMPONENT_FILES) {
    errors.push(`Only ${coveredComponents} component files in coverage; need at least ${MIN_COMPONENT_FILES}.`);
  }
  const component = sum(components);
  const componentLines = share(component.linesHit, component.linesFound);
  const componentFunctions = share(component.functionsHit, component.functionsFound);
  if (componentLines < COMPONENT_LINES_LIMIT) {
    errors.push(`Component line coverage is ${percent(componentLines)}, below the ${percent(COMPONENT_LINES_LIMIT)} minimum.`);
  }
  if (componentFunctions < COMPONENT_FUNCTIONS_LIMIT) {
    errors.push(`Component function coverage is ${percent(componentFunctions)}, below the ${percent(COMPONENT_FUNCTIONS_LIMIT)} minimum.`);
  }

  const stores = files.filter((item) => STORE_PATTERN.test(item.file));
  const store = sum(stores);
  const storeLines = share(store.linesHit, store.linesFound);
  const storeFunctions = share(store.functionsHit, store.functionsFound);
  if (storeLines < STORE_LINES_LIMIT) {
    errors.push(`Store line coverage is ${percent(storeLines)}, below the ${percent(STORE_LINES_LIMIT)} minimum.`);
  }
  if (storeFunctions < STORE_FUNCTIONS_LIMIT) {
    errors.push(`Store function coverage is ${percent(storeFunctions)}, below the ${percent(STORE_FUNCTIONS_LIMIT)} minimum.`);
  }

  for (const [file, floor] of FILE_LINE_FLOORS) {
    const record = files.find((item) => item.file === file);
    if (!record) {
      errors.push(`No coverage record for ${file}; need at least ${percent(floor)} of lines.`);
      continue;
    }
    const lines = share(record.linesHit, record.linesFound);
    if (lines < floor) {
      errors.push(`${file} line coverage is ${percent(lines)}, below the ${percent(floor)} minimum.`);
    }
  }

  return errors;
}
