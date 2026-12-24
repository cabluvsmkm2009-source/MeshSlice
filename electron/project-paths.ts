// Project files that the user picked in a main-process dialog.
// The Recent list in the renderer can open only these paths, so a damaged page cannot read other files.
import fs from 'node:fs/promises';
import path from 'node:path';

const FILE_NAME = 'open-projects.json';
const MAX_PATHS = 40;

/** True when the file name has a project extension. */
export function isProjectPath(filePath: string): boolean {
  return typeof filePath === 'string' && /\.(meshslice|json)$/i.test(filePath);
}

function storePath(userDataDir: string): string {
  return path.join(userDataDir, FILE_NAME);
}

/** Full paths of the projects the user picked before, newest first. */
export async function readKnownProjects(userDataDir: string): Promise<string[]> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(storePath(userDataDir), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p): p is string => typeof p === 'string' && isProjectPath(p))
      .map((p) => path.resolve(p));
  } catch {
    return [];
  }
}

/** Remember a project file that the user picked in the Open or Save dialog. */
export async function rememberProject(userDataDir: string, filePath: string): Promise<void> {
  if (!isProjectPath(filePath)) return;
  const resolved = path.resolve(filePath);
  const list = (await readKnownProjects(userDataDir)).filter((p) => p !== resolved);
  list.unshift(resolved);
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    const file = storePath(userDataDir);
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(list.slice(0, MAX_PATHS)), 'utf8');
    await fs.rename(tmp, file);
  } catch {
    // Remembering paths is only a convenience. A failed write must not stop the project from opening.
  }
}

/** True when this project path was picked by the user in a main-process dialog. */
export async function isKnownProject(userDataDir: string, filePath: string): Promise<boolean> {
  if (!isProjectPath(filePath)) return false;
  const resolved = path.resolve(filePath);
  return (await readKnownProjects(userDataDir)).includes(resolved);
}
