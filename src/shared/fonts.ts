// Rules for font entries that the renderer and the Electron main process share.

export const FONT_EXTS = ['ttf', 'otf', 'woff'] as const;
export const FONT_ID_RE = /^font_[a-z0-9]{6,32}$/;
export const MAX_FONT_NAME = 60;

export function isFontId(id: unknown): id is string {
  return typeof id === 'string' && FONT_ID_RE.test(id);
}

export function isFontExt(ext: unknown): ext is string {
  return typeof ext === 'string' && (FONT_EXTS as readonly string[]).includes(ext);
}
