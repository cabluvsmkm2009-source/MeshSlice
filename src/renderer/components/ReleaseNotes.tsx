import { releaseNoteLines, type ReleaseNoteLine } from '../../shared/update';

function lineClass(kind: ReleaseNoteLine['kind']): string | undefined {
  if (kind === 'heading') return 'release-note-heading';
  if (kind === 'item') return 'release-note-item';
  return undefined;
}

/** Release notes as clean text lines: headings, list items and paragraphs. */
export function ReleaseNotes({ notes, className = 'muted small' }: { notes: string; className?: string }) {
  const lines = releaseNoteLines(notes);
  if (lines.length === 0) return null;
  return (
    <div className={`release-notes ${className}`}>
      {lines.map((line, i) => (
        <p key={`${i}-${line.text}`} className={lineClass(line.kind)}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
