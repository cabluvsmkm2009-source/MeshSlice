const EXTERNAL_HOSTS = new Set(['github.com', 'tailscale.com']);

/** Allow only known https sites, with no username or password in the link. */
export function safeExternalUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!EXTERNAL_HOSTS.has(url.hostname)) return null;
  if (url.username || url.password) return null;
  return url.toString();
}

/** Allow only Bambu Connect 3MF import links. */
export function safeBambuConnectUrl(raw: string): string | null {
  if (raw.includes('\0')) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'bambu-connect:') return null;
  if (url.hostname !== 'import-file') return null;
  const path = url.searchParams.get('path') ?? '';
  const name = url.searchParams.get('name') ?? '';
  if (!path.endsWith('.gcode.3mf')) return null;
  if (!name.trim()) return null;
  return url.toString();
}
