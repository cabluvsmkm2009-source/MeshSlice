// A small file with what went wrong, so a problem can be looked at later. It stays on this computer.
// No Electron import, so it can be tested. It must never hold a key, and never stop the app.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_BYTES = 500_000;
const MAX_LINE = 2000;
let folder = '';
let version = '';

export function problemLogFile(userDataDir: string): string {
  return path.join(userDataDir, 'logs', 'problems.log');
}

/** Say where the log goes. Before this, problems are not written. */
export function startProblemLog(userDataDir: string, appVersion: string): void {
  folder = userDataDir;
  version = appVersion;
}

/** Take out keys, tokens, passwords in addresses and the home folder, which holds the name of the person. */
export function cleanLogText(text: string): string {
  return text
    .split(os.homedir())
    .join('~')
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/(\/\/)[^\s/@]+@/g, '$1***@')
    .replace(/([\w-]*(?:key|token|password|passwd|secret|code)["']?\s*[=:]\s*["']?)(?!\*{3})[^\s"'&,}]+/gi, '$1***')
    .replace(/\s+/g, ' ')
    .trim();
}

export function logProblem(where: string, problem: unknown): void {
  if (!folder) return;
  try {
    const text = problem instanceof Error ? (problem.stack ?? `${problem.name}: ${problem.message}`) : String(problem);
    const line = `${new Date().toISOString()} ${version} ${process.platform} ${where}: ${cleanLogText(text).slice(0, MAX_LINE)}\n`;
    const file = problemLogFile(folder);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size + line.length > MAX_BYTES) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, line, { mode: 0o600 });
  } catch {
    // Without a log the app still works.
  }
}
