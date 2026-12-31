/** Default update feed: the latest.json file on the GitHub releases page. */
export const DEFAULT_UPDATE_FEED_URL = 'https://github.com/cabluvsmkm2009-source/MeshSlice/releases/latest/download/latest.json';

/** One line of the release notes. Headings and list items come from the simple markdown in the feed notes. */
export interface ReleaseNoteLine {
  kind: 'heading' | 'text' | 'item';
  text: string;
}

/** Remove the markdown markers from one line: **bold**, *italic*, `code` and [links](url). */
export function cleanReleaseText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)\*([^*\s][^*]*)\*/g, '$1$2')
    .trim();
}

/** Turn release notes (plain text with simple markdown) into clean lines for the update windows. */
export function releaseNoteLines(notes: string): ReleaseNoteLine[] {
  const lines: ReleaseNoteLine[] = [];
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      const text = cleanReleaseText(heading[1]);
      if (text) lines.push({ kind: 'heading', text });
      continue;
    }
    if (/^\*\*[^*]+\*\*:?$/.test(line) || /^__[^_]+__:?$/.test(line)) {
      const text = cleanReleaseText(line);
      if (text) lines.push({ kind: 'heading', text });
      continue;
    }
    const item = /^[-*+]\s+(.*)$/.exec(line);
    if (item) {
      const text = cleanReleaseText(item[1]);
      if (text) lines.push({ kind: 'item', text });
      continue;
    }
    const text = cleanReleaseText(line);
    if (text) lines.push({ kind: 'text', text });
  }
  return lines;
}
