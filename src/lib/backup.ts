import { songCapo } from './capo';
import { backupStamp } from './format';
import type { BackupFile, Setlist, Song } from '../types';

export function downloadBackup(songs: Song[], setlists: Setlist[]): void {
  const payload: BackupFile = {
    app: 'chordify',
    version: 1,
    exportedAt: new Date().toISOString(),
    songs,
    setlists,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `chordify-backup-${backupStamp(new Date())}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function parseBackup(value: unknown): { songs: Song[]; setlists: Setlist[] } {
  if (!isRecord(value)) throw new Error('That file is not a Chordify backup.');
  if (value.version != null && value.version !== 1) {
    throw new Error('This backup was made by a newer Chordify and cannot be read here.');
  }
  if (!Array.isArray(value.songs)) throw new Error('Backup is missing a song list.');

  const songs = value.songs.map((song, index) => readSong(song, index));
  const setlists = Array.isArray(value.setlists)
    ? value.setlists.map((setlist, index) => readSetlist(setlist, index))
    : [];
  return { songs, setlists };
}

function readSong(value: unknown, index: number): Song {
  if (!isRecord(value)) throw new Error(`Song ${index + 1} in the backup is not an object.`);
  const label = `Song ${index + 1}`;
  const id = readId(value.id, label);
  const title = readString(value.title, `${label} is missing a title.`).trim();
  if (!title) throw new Error(`${label} has an empty title.`);
  if (title.length > 200) throw new Error(`${label} has a title that is too long.`);

  const artist = typeof value.artist === 'string' ? value.artist.trim().slice(0, 200) : '';
  const key = typeof value.key === 'string' ? value.key.trim().slice(0, 40) : '';
  const rawBody = typeof value.body === 'string' ? value.body : value.chordpro;
  if (typeof rawBody !== 'string') throw new Error(`${label} is missing ChordPro lyrics.`);
  if (rawBody.length > 200_000) throw new Error(`${label} is too large to import.`);

  return {
    id,
    title,
    artist,
    key,
    capo: songCapo({ capo: value.capo, body: rawBody }),
    body: rawBody,
    createdAt: readTime(value.createdAt, Date.now()),
    updatedAt: readTime(value.updatedAt, Date.now()),
    lastPlayedAt: readLastPlayed(value.lastPlayedAt, label),
  };
}

function readSetlist(value: unknown, index: number): Setlist {
  if (!isRecord(value)) throw new Error(`Setlist ${index + 1} in the backup is not an object.`);
  const label = `Setlist ${index + 1}`;
  const name = readString(value.name, `${label} is missing a name.`).trim();
  if (!name) throw new Error(`${label} has an empty name.`);
  return {
    id: readId(value.id, label),
    name: name.slice(0, 120),
    songIds: uniqueIds(value.songIds),
    createdAt: readTime(value.createdAt, Date.now()),
    updatedAt: readTime(value.updatedAt, Date.now()),
  };
}

function uniqueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 80 || seen.has(item)) continue;
    seen.add(item);
    ids.push(item);
  }
  return ids;
}

function readId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 80) {
    throw new Error(`${label} has an invalid id.`);
  }
  return value.trim();
}

function readString(value: unknown, message: string): string {
  if (typeof value !== 'string') throw new Error(message);
  return value;
}

function readTime(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

function readLastPlayed(value: unknown, label: string): number | null {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error(`${label} has an invalid last-played date.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
