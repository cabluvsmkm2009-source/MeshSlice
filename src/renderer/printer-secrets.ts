// Move old page-storage printer tokens into the OS keychain without losing them.
// Pure helper (except for the save callback), so failure paths can be tested.
import type { PrinterConfig, PrinterSecrets, SecretSaveResult } from '../shared/api';

export interface SecretMigrationResult {
  /** Printer list to use in memory after a good migration, or the unchanged list on failure. */
  printers: PrinterConfig[];
  migrated: boolean;
  /** True when page storage held a token and the safe copy was saved, so the page copy can be removed. */
  needsScrub: boolean;
  error?: string;
}

function clean(text: unknown): string {
  return typeof text === 'string' ? text.trim() : '';
}

/**
 * Load keychain tokens into the printer list and save old page tokens that have no keychain entry yet.
 * A keychain token always wins over an old page token. If any save fails, nothing is returned for
 * page-storage scrubbing and the old page tokens stay in use.
 */
export async function migratePrinterSecrets(
  pagePrinters: PrinterConfig[],
  loaded: Record<string, PrinterSecrets> | null | undefined,
  save?: (id: string, secrets: PrinterSecrets) => Promise<SecretSaveResult>,
): Promise<SecretMigrationResult> {
  const map: Record<string, PrinterSecrets> = {};
  if (loaded && typeof loaded === 'object') {
    for (const [id, value] of Object.entries(loaded)) {
      if (!id || !value || typeof value !== 'object') continue;
      const apiKey = clean(value.apiKey);
      const obicoToken = clean(value.obicoToken);
      if (apiKey || obicoToken) map[id] = { ...(apiKey ? { apiKey } : {}), ...(obicoToken ? { obicoToken } : {}) };
    }
  }
  let anyLegacy = false;
  for (const p of pagePrinters) {
    const saved = map[p.id] ?? {};
    const legacyApi = clean(p.apiKey);
    const legacyObico = clean(p.obicoToken);
    if (legacyApi || legacyObico) anyLegacy = true;
    const addApi = !saved.apiKey && legacyApi ? legacyApi : '';
    const addObico = !saved.obicoToken && legacyObico ? legacyObico : '';
    if (!addApi && !addObico) continue;
    if (!save) {
      return {
        printers: pagePrinters,
        migrated: false,
        needsScrub: false,
        error:
          'The operating system keychain is not available. Old printer tokens were kept in page storage and were not removed.',
      };
    }
    const combined: PrinterSecrets = {
      ...(saved.apiKey || addApi ? { apiKey: saved.apiKey || addApi } : {}),
      ...(saved.obicoToken || addObico ? { obicoToken: saved.obicoToken || addObico } : {}),
    };
    let res: SecretSaveResult;
    try {
      res = await save(p.id, combined);
    } catch (err) {
      return {
        printers: pagePrinters,
        migrated: false,
        needsScrub: false,
        error: `The printer token was not saved in the operating system keychain: ${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
    if (!res || !res.ok) {
      return {
        printers: pagePrinters,
        migrated: false,
        needsScrub: false,
        error: res?.error ?? 'The printer token was not saved in the operating system keychain.',
      };
    }
    map[p.id] = combined;
  }

  // Prefer the keychain copy; a legacy page token is used only when the keychain has none.
  const printers = pagePrinters.map((p) => {
    const saved = map[p.id] ?? {};
    const apiKey = saved.apiKey || clean(p.apiKey);
    const obicoToken = saved.obicoToken || clean(p.obicoToken);
    return {
      ...p,
      apiKey,
      ...(obicoToken ? { obicoToken } : {}),
    };
  });
  return { printers, migrated: true, needsScrub: anyLegacy };
}
