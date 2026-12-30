// Project files are JSON, compressed with gzip when that makes them smaller.
// Older plain JSON .meshslice files still open.
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

/** True for bytes that start with the gzip magic number. */
export function isGzipFile(data: Uint8Array): boolean {
  return data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
}

/** Encode project JSON. Uses gzip when the result is smaller than the plain text. */
export function encodeProjectFile(content: string | Uint8Array): Uint8Array {
  const raw = typeof content === 'string' ? strToU8(content) : content;
  try {
    const gz = gzipSync(raw, { level: 6 });
    return gz.length < raw.length ? gz : raw;
  } catch {
    return raw;
  }
}

/** Decode a plain or gzip-compressed project file. Throws when gzip data is damaged. */
export function decodeProjectFile(data: Uint8Array): string {
  return strFromU8(isGzipFile(data) ? gunzipSync(data) : data);
}
