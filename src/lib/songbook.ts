import { parseChordPro } from './chordpro';
import { readCapo, songRevision } from './capo';
import type { Song } from '../types';

const files = import.meta.glob('../../songbook/*.chopro', {
  eager: true,
  query: '?raw',
  import: 'default',
});

const CATALOG_STAMP = Date.parse('2026-12-02T00:00:00Z');

/** Demo charts replaced by the committed songbook. */
export const DEMO_SONG_IDS = [
  '6f0a9b2e-1c44-4a1e-9d31-0a5c2e7b1001',
  '6f0a9b2e-1c44-4a1e-9d31-0a5c2e7b1002',
] as const;

export interface CatalogSong extends Song {
  revision: string;
}

export function loadCatalog(): CatalogSong[] {
  return Object.entries(files)
    .map(([path, source]) => catalogSong(path, source))
    .sort((left, right) => left.title.localeCompare(right.title));
}

export function catalogRevision(id: string): string | undefined {
  return loadCatalog().find((song) => song.id === id)?.revision;
}

function catalogSong(path: string, source: unknown): CatalogSong {
  const body = typeof source === 'string' ? source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') : '';
  const chart = parseChordPro(body);
  const slug = path.split(/[/\\]/).pop()?.replace(/\.chopro$/i, '') || 'song';
  const song: Song = {
    id: `songbook-${slug}`,
    title: chart.title?.trim() || slug,
    artist: chart.artist?.trim() ?? '',
    key: chart.key?.trim() || 'C',
    capo: readCapo(chart.capo),
    body,
    createdAt: CATALOG_STAMP,
    updatedAt: CATALOG_STAMP,
    lastPlayedAt: null,
  };
  return { ...song, revision: songRevision(song) };
}
