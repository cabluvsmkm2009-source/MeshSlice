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

/** The longest text the app can hold. Nothing above this can be read, so it is not worth unpacking. */
const MAX_TEXT = 2 ** 29;

/** Decode a plain or gzip-compressed project file. Throws when gzip data is damaged. */
export function decodeProjectFile(data: Uint8Array): string {
  if (!isGzipFile(data)) return strFromU8(data);
  // The last four bytes say how large the content is. The unpacker takes that much memory and no more.
  const size = data.length < 18 ? 0 : new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(data.length - 4, true);
  if (size > MAX_TEXT) throw new Error('The project file is too large to open.');
  return strFromU8(gunzipSync(data));
}
