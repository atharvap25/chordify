import type { Song } from '../types';

/** Capo fret, clamped to a guitar neck. 0 means the nut. */
export function readCapo(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(/-?\d+/.exec(value)?.[0])
        : Number.NaN;
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(11, Math.trunc(numeric)));
}

export function songCapo(song: { capo?: unknown; body?: string }): number {
  if (song.capo != null && song.capo !== '') return readCapo(song.capo);
  const match = typeof song.body === 'string' ? /\{capo\s*:\s*([^}]*)\}/i.exec(song.body) : null;
  return match ? readCapo(match[1]) : 0;
}

/** Keep a single `{capo: N}` directive at the top of a chart, or remove it when the capo is off. */
export function writeCapoDirective(body: string, capo: number): string {
  const stripped = body.replace(/^[ \t]*\{capo\s*:[^}\n]*\}[ \t]*\r?\n?/gim, '');
  const fret = readCapo(capo);
  if (fret <= 0) return stripped;
  return `{capo: ${fret}}\n${stripped.replace(/^(?:[ \t]*\r?\n)+/, '')}`;
}

export function songRevision(song: Pick<Song, 'title' | 'artist' | 'key' | 'capo' | 'body'>): string {
  const text = `${song.title}\n${song.artist}\n${song.key}\n${song.capo}\n${song.body}`;
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash, 33) ^ text.charCodeAt(index);
  }
  return (hash >>> 0).toString(16);
}
