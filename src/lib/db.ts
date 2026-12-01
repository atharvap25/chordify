import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { SEED_SONGS } from './seed';
import type { ImportCounts, Setlist, Song } from '../types';

interface MetaRow {
  key: string;
  seeded: boolean;
}

interface ChordifyDB extends DBSchema {
  songs: {
    key: string;
    value: Song;
  };
  setlists: {
    key: string;
    value: Setlist;
  };
  meta: {
    key: string;
    value: MetaRow;
  };
}

const DB_NAME = 'chordify';
const DB_VERSION = 1;

let database: Promise<IDBPDatabase<ChordifyDB>> | null = null;
let seedPromise: Promise<void> | null = null;

export function getDB(): Promise<IDBPDatabase<ChordifyDB>> {
  database ??= openDB<ChordifyDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('songs')) {
        db.createObjectStore('songs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('setlists')) {
        db.createObjectStore('setlists', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    },
  }).catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

export async function loadLibrary(): Promise<{ songs: Song[]; setlists: Setlist[] }> {
  await ensureSeeded();
  const db = await getDB();
  const [songs, setlists] = await Promise.all([db.getAll('songs'), db.getAll('setlists')]);
  return { songs, setlists };
}

export async function persistSong(song: Song): Promise<void> {
  const db = await getDB();
  await db.put('songs', song);
}

export async function persistSetlist(setlist: Setlist): Promise<void> {
  const db = await getDB();
  await db.put('setlists', setlist);
}

export async function removeSetlist(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('setlists', id);
}

export async function markPlayed(id: string, at: number): Promise<Song | null> {
  const db = await getDB();
  const song = await db.get('songs', id);
  if (!song) return null;
  const next = { ...song, lastPlayedAt: at };
  await db.put('songs', next);
  return next;
}

export async function removeSong(id: string): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['songs', 'setlists'], 'readwrite');
  const setlistStore = tx.objectStore('setlists');
  await tx.objectStore('songs').delete(id);
  const setlists = await setlistStore.getAll();
  const now = Date.now();
  for (const setlist of setlists) {
    if (!setlist.songIds.includes(id)) continue;
    await setlistStore.put({
      ...setlist,
      songIds: setlist.songIds.filter((songId) => songId !== id),
      updatedAt: now,
    });
  }
  await tx.done;
}

export async function importEntries(songs: Song[], setlists: Setlist[]): Promise<ImportCounts> {
  const db = await getDB();
  const tx = db.transaction(['songs', 'setlists'], 'readwrite');
  const songStore = tx.objectStore('songs');
  const setlistStore = tx.objectStore('setlists');
  const counts: ImportCounts = {
    songsAdded: 0,
    songsUpdated: 0,
    setlistsAdded: 0,
    setlistsUpdated: 0,
  };

  for (const song of songs) {
    const existing = await songStore.get(song.id);
    await songStore.put(song);
    if (existing) counts.songsUpdated += 1;
    else counts.songsAdded += 1;
  }

  for (const setlist of setlists) {
    const existing = await setlistStore.get(setlist.id);
    await setlistStore.put(setlist);
    if (existing) counts.setlistsUpdated += 1;
    else counts.setlistsAdded += 1;
  }

  await tx.done;
  return counts;
}

function ensureSeeded(): Promise<void> {
  seedPromise ??= seedOnce().catch((error: unknown) => {
    seedPromise = null;
    throw error;
  });
  return seedPromise;
}

async function seedOnce(): Promise<void> {
  const db = await getDB();
  const existing = await db.get('meta', 'seed');
  if (existing?.seeded) return;

  const tx = db.transaction(['songs', 'meta'], 'readwrite');
  const songs = tx.objectStore('songs');
  const count = await songs.count();
  if (count === 0) {
    for (const song of SEED_SONGS) {
      await songs.add(song);
    }
  }
  await tx.objectStore('meta').put({ key: 'seed', seeded: true });
  await tx.done;
}
