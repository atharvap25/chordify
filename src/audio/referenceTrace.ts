export const REFERENCE_HOP_HZ = 10;

export interface ReferenceFrame {
  /** Milliseconds from the start of the recording. */
  t: number;
  cens: number[];
  vocal: number;
  chordIndex: number;
}

/** Lightweight rehearsal trace. The score follower warps live audio against these frames. */
export interface ReferenceTrace {
  app: 'chordify';
  kind: 'ref';
  version: 1;
  songId: string;
  hopHz: number;
  frames: ReferenceFrame[];
}

export function isReferenceTrace(value: unknown): value is ReferenceTrace {
  if (!value || typeof value !== 'object') return false;
  const trace = value as Partial<ReferenceTrace>;
  return trace.app === 'chordify' && trace.kind === 'ref' && trace.version === 1 && typeof trace.songId === 'string' && Array.isArray(trace.frames);
}

export function referenceFilename(title: string, songId: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || songId}.ref.json`;
}

export function downloadReference(trace: ReferenceTrace, filename: string): void {
  const blob = new Blob([JSON.stringify(trace)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
