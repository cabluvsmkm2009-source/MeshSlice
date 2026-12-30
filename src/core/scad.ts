// OpenSCAD support: .scad source files are rendered to a mesh with the OpenSCAD
// command-line program (electron/openscad.ts). These helpers are pure so tests can use them.

/** File extension of OpenSCAD source files. */
export const SCAD_EXTENSIONS = ['scad'];

export function isScadExt(ext: string): boolean {
  return SCAD_EXTENSIONS.includes(ext.toLowerCase());
}

/**
 * Read parameter overrides of the form `name=value`, separated by `;` or new lines.
 * A `;` inside a double-quoted text value does not split. Returns OpenSCAD `-D` values,
 * for example "size=30; label=\"box\"" -> ['size=30', 'label="box"'].
 */
export function parseScadParams(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuote = false;
  const push = () => {
    const part = cur.trim();
    cur = '';
    if (!part) return;
    const eq = part.indexOf('=');
    if (eq <= 0) throw new Error(`Parameter "${part}" is not in the form name=value.`);
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
      throw new Error(`Parameter name "${name}" is not valid. Use letters, digits and _ ($ is allowed for OpenSCAD special variables).`);
    }
    if (!value) throw new Error(`Parameter "${name}" has no value.`);
    out.push(`${name}=${value}`);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      cur += ch;
      if (ch === '"' && text[i - 1] !== '\\') inQuote = false;
      continue;
    }
    if (ch === '"') {
      inQuote = true;
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      push();
      continue;
    }
    cur += ch;
  }
  if (inQuote) throw new Error('A text value is missing its closing quote.');
  push();
  return out;
}

/** Places where OpenSCAD is usually installed, in try order: PATH first, then the system places. */
export function openScadCandidates(platform: string, env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  const sep = platform === 'win32' ? ';' : ':';
  const names = platform === 'win32' ? ['openscad.com', 'openscad.exe'] : ['openscad'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(sep)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (!d) continue;
    for (const n of names) out.push(platform === 'win32' ? `${d}\\${n}` : `${d}/${n}`);
  }
  const home = env.HOME ?? env.USERPROFILE ?? '';
  if (platform === 'darwin') {
    out.push('/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD');
    if (home) out.push(`${home}/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD`);
    out.push('/opt/homebrew/bin/openscad', '/usr/local/bin/openscad', '/opt/local/bin/openscad');
  } else if (platform === 'win32') {
    const pf = env.ProgramFiles ?? 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    out.push(`${pf}\\OpenSCAD\\openscad.com`, `${pf}\\OpenSCAD\\openscad.exe`);
    out.push(`${pf86}\\OpenSCAD\\openscad.com`, `${pf86}\\OpenSCAD\\openscad.exe`);
    if (env.LOCALAPPDATA)
      out.push(`${env.LOCALAPPDATA}\\Programs\\OpenSCAD\\openscad.com`, `${env.LOCALAPPDATA}\\Programs\\OpenSCAD\\openscad.exe`);
  } else {
    if (home) out.push(`${home}/.local/bin/openscad`);
    out.push('/usr/bin/openscad', '/usr/local/bin/openscad', '/snap/bin/openscad', '/var/lib/flatpak/exports/bin/org.openscad.OpenSCAD');
  }
  return [...new Set(out)];
}

/** Version text from `openscad --version`, for example "2021.01". Empty when the text has none. */
export function parseOpenScadVersion(output: string): string {
  const m = output.match(/OpenSCAD version\s+([0-9][^\s(]*)/i);
  return m ? m[1] : '';
}

/** One-line error text for an OpenSCAD run that failed. */
export function openScadFailure(exitCode: number | null, output: string, timeoutSeconds: number): string {
  if (timeoutSeconds > 0) return `OpenSCAD did not finish in ${timeoutSeconds} second${timeoutSeconds === 1 ? '' : 's'}.`;
  // OpenSCAD prints cache statistics on every run. Keep the lines that tell what went wrong.
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const useful = lines.filter((l) => /^(ERROR|WARNING):|not a 3D object|^Current top level object|Can't parse file/i.test(l));
  const text = (useful.length ? useful.join('\n') : lines.join('\n')).slice(-900);
  const head = `OpenSCAD failed (exit ${exitCode ?? '?'}).`;
  return text ? `${head} ${text}` : `${head} No output.`;
}
