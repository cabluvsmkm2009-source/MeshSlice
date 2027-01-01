// Printer tokens kept outside the page storage. The main process encrypts them
// with the operating system keychain (Electron safeStorage: Keychain on macOS,
// DPAPI on Windows, libsecret or KWallet on Linux) before they touch the disk.
import fs from 'node:fs/promises';
import path from 'node:path';

export interface PrinterSecrets {
  apiKey?: string;
  obicoToken?: string;
  /** Keys are saved, but the keychain did not open them. */
  unreadable?: boolean;
}

export interface SecretCodec {
  /** True only when the operating system gives real encryption. */
  available(): boolean | Promise<boolean>;
  encrypt(text: string): string | Promise<string>;
  decrypt(data: string): string | null | Promise<string | null>;
}

export interface SecretSaveResult {
  ok: boolean;
  error?: string;
}

interface SecretFileEntry {
  data: string;
}

type SecretFile = Record<string, SecretFileEntry>;

function cleanSecrets(raw: unknown): PrinterSecrets {
  const out: PrinterSecrets = {};
  if (!raw || typeof raw !== 'object') return out;
  const s = raw as Record<string, unknown>;
  if (typeof s.apiKey === 'string' && s.apiKey.trim()) out.apiKey = s.apiKey.trim();
  if (typeof s.obicoToken === 'string' && s.obicoToken.trim()) out.obicoToken = s.obicoToken.trim();
  return out;
}

function unavailableError(): string {
  return 'The operating system keychain is not available. MeshSlice Studio did not save the printer token to disk. Unlock the keychain (or install a keyring on Linux) and save the printer again.';
}

function lockedError(): string {
  return 'The operating system keychain did not open the saved keys of this printer, so they were not changed. Unlock the keychain and save the printer again.';
}

async function readFile(file: string): Promise<SecretFile> {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: SecretFile = {};
    for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof id !== 'string' || !id || !entry || typeof entry !== 'object') continue;
      const data = (entry as Record<string, unknown>).data;
      if (typeof data === 'string' && data) out[id] = { data };
    }
    return out;
  } catch {
    // A missing or damaged file is the same as no saved tokens.
    return {};
  }
}

async function writeFile(file: string, data: SecretFile): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tmp, 0o600).catch(() => undefined);
  await fs.rename(tmp, file);
}

// Changes run one after another: two at once would each write the list without the other's change.
let changes: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
  const run = changes.then(change, change);
  changes = run.catch(() => undefined);
  return run;
}

/** The tokens of one entry. Null when the keychain does not open it. */
async function openEntry(codec: SecretCodec, entry: SecretFileEntry): Promise<PrinterSecrets | null> {
  const text = (await codec.available()) ? await codec.decrypt(entry.data) : null;
  if (text === null) return null;
  try {
    return cleanSecrets(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Read and decrypt all saved printer tokens. An entry that the keychain does not open is marked, not left out. */
export async function loadSecrets(file: string, codec: SecretCodec): Promise<Record<string, PrinterSecrets>> {
  const out: Record<string, PrinterSecrets> = {};
  for (const [id, entry] of Object.entries(await readFile(file))) {
    const secrets = await openEntry(codec, entry);
    if (!secrets) out[id] = { unreadable: true };
    else if (secrets.apiKey || secrets.obicoToken) out[id] = secrets;
  }
  return out;
}

/**
 * Save the tokens of one printer. A token that is left out keeps its saved value, an empty one is removed,
 * and an entry without tokens goes. No token is written unencrypted.
 */
export function savePrinterSecret(file: string, codec: SecretCodec, id: string, raw: unknown): Promise<SecretSaveResult> {
  return oneAtATime(() => saveNow(file, codec, id, raw));
}

async function removeEntry(file: string, data: SecretFile, key: string): Promise<SecretSaveResult> {
  delete data[key];
  try {
    await writeFile(file, data);
  } catch (err) {
    return { ok: false, error: `The printer token could not be removed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true };
}

/** True when the saved entry exists and a working keychain still cannot open it (for example, saved under another app name). */
async function staleEntry(codec: SecretCodec, entry: SecretFileEntry | undefined): Promise<boolean> {
  return !!entry && (await codec.available()) && (await openEntry(codec, entry)) === null;
}

async function saveNow(file: string, codec: SecretCodec, id: string, raw: unknown): Promise<SecretSaveResult> {
  const key = String(id ?? '').trim();
  if (!key) return { ok: false, error: 'The printer has no id.' };
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const left = (['apiKey', 'obicoToken'] as const).filter((k) => typeof given[k] !== 'string');
  const secrets = cleanSecrets(raw);
  // Nothing was typed or cleared. Keep the saved keys, but drop an entry that the working keychain cannot open,
  // so its message does not stay forever (for example on Moonraker, where the key is optional).
  if (left.length === 2) {
    const data = await readFile(file);
    if (await staleEntry(codec, data[key])) return removeEntry(file, data, key);
    return { ok: true };
  }
  if (left.length > 0) {
    const data = await readFile(file);
    const entry = data[key];
    const saved = entry ? await openEntry(codec, entry) : {};
    if (saved) for (const k of left) if (saved[k]) secrets[k] = saved[k];
    if (!saved && !secrets.apiKey && !secrets.obicoToken) {
      // The entry cannot be opened and no new key was typed. If the keychain works, the entry is stale and goes
      // with the cleared key; a locked keychain keeps the saved keys.
      if (await staleEntry(codec, entry)) return removeEntry(file, data, key);
      return { ok: false, error: lockedError() };
    }
  }
  if (!secrets.apiKey && !secrets.obicoToken) {
    const data = await readFile(file);
    if (data[key]) return removeEntry(file, data, key);
    return { ok: true };
  }
  if (!(await codec.available())) return { ok: false, error: unavailableError() };
  let encrypted: string;
  try {
    encrypted = await codec.encrypt(JSON.stringify(secrets));
  } catch (err) {
    return { ok: false, error: `The printer token could not be encrypted: ${err instanceof Error ? err.message : String(err)}` };
  }
  // Read the file only after the keychain work, so a slow keychain cannot drop another printer's save.
  const data = await readFile(file);
  data[key] = { data: encrypted };
  try {
    await writeFile(file, data);
  } catch (err) {
    return { ok: false, error: `The printer token could not be saved: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true };
}

/** Delete the saved tokens of one printer. */
export function deletePrinterSecret(file: string, id: string): Promise<void> {
  return oneAtATime(() => deleteNow(file, id));
}

async function deleteNow(file: string, id: string): Promise<void> {
  const data = await readFile(file);
  if (!data[id]) return;
  delete data[id];
  try {
    await writeFile(file, data);
  } catch {
    // Removing a token is best effort; the file is not left half written.
  }
}
