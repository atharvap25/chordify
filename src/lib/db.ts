import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isReferenceTrace, type ReferenceTrace } from '../audio/referenceTrace';
import { songCapo, songRevision } from './capo';
import { DEMO_SONG_IDS, catalogRevision, loadCatalog } from './songbook';
import type { ImportCounts, Setlist, Song } from '../types';

interface MetaRow {
  key: string;
  seeded?: boolean;
  revision?: string;
  dirty?: boolean;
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
  references: {
    key: string;
    value: ReferenceTrace;
  };
}

const DB_NAME = 'chordify';
const DB_VERSION = 2;

let database: Promise<IDBPDatabase<ChordifyDB>> | null = null;
let syncPromise: Promise<void> | null = null;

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
      if (!db.objectStoreNames.contains('references')) {
        db.createObjectStore('references', { keyPath: 'songId' });
      }
    },
  }).catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

export async function loadLibrary(): Promise<{ songs: Song[]; setlists: Setlist[] }> {
  await syncSongbook();
  const db = await getDB();
  const [songs, setlists] = await Promise.all([db.getAll('songs'), db.getAll('setlists')]);
  return { songs: songs.map(normalizeSong), setlists };
}

export async function loadReference(songId: string): Promise<ReferenceTrace | null> {
  const db = await getDB();
  const stored = await db.get('references', songId);
  return isReferenceTrace(stored) ? stored : null;
}

export async function saveReference(trace: ReferenceTrace): Promise<void> {
  const db = await getDB();
  await db.put('references', trace);
}

export async function persistSong(song: Song): Promise<void> {
  const db = await getDB();
  const next = normalizeSong(song);
  const tx = db.transaction(['songs', 'meta'], 'readwrite');
  await tx.objectStore('songs').put(next);
  const applied = await tx.objectStore('meta').get(`book:${next.id}`);
  const revision = songRevision(next);
  if (applied?.revision && applied.revision !== revision) {
    await tx.objectStore('meta').put({ key: `dirty:${next.id}`, dirty: true });
  } else if (applied?.revision) {
    await tx.objectStore('meta').delete(`dirty:${next.id}`);
  }
  await tx.done;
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
  const tx = db.transaction(['songs', 'setlists', 'meta'], 'readwrite');
  const songStore = tx.objectStore('songs');
  const setlistStore = tx.objectStore('setlists');
  const meta = tx.objectStore('meta');
  const counts: ImportCounts = {
    songsAdded: 0,
    songsUpdated: 0,
    setlistsAdded: 0,
    setlistsUpdated: 0,
  };

  for (const song of songs) {
    const next = normalizeSong(song);
    const existing = await songStore.get(next.id);
    await songStore.put(next);
    const committed = catalogRevision(next.id);
    if (committed && committed !== songRevision(next)) {
      await meta.put({ key: `dirty:${next.id}`, dirty: true });
    }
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

function syncSongbook(): Promise<void> {
  syncPromise ??= syncOnce().catch((error: unknown) => {
    syncPromise = null;
    throw error;
  });
  return syncPromise;
}

async function syncOnce(): Promise<void> {
  const db = await getDB();
  const catalog = loadCatalog();
  const catalogIds = new Set(catalog.map((song) => song.id));
  const demos = new Set<string>(DEMO_SONG_IDS);
  const tx = db.transaction(['songs', 'setlists', 'meta'], 'readwrite');
  const songs = tx.objectStore('songs');
  const setlists = tx.objectStore('setlists');
  const meta = tx.objectStore('meta');

  for (const id of demos) await songs.delete(id);
  const storedSetlists = await setlists.getAll();
  const now = Date.now();
  for (const setlist of storedSetlists) {
    const songIds = setlist.songIds.filter((id) => !demos.has(id));
    if (songIds.length === setlist.songIds.length) continue;
    await setlists.put({ ...setlist, songIds, updatedAt: now });
  }

  for (const entry of catalog) {
    const dirty = await meta.get(`dirty:${entry.id}`);
    const existing = await songs.get(entry.id);
    if (dirty?.dirty && existing) continue;
    const { revision, ...song } = entry;
    await songs.put({
      ...song,
      createdAt: existing?.createdAt ?? song.createdAt,
      updatedAt: existing && songRevision(normalizeSong(existing)) === revision ? existing.updatedAt : song.updatedAt,
      lastPlayedAt: existing?.lastPlayedAt ?? null,
    });
    await meta.put({ key: `book:${entry.id}`, revision });
  }

  const stored = await songs.getAll();
  for (const song of stored) {
    if (!song.id.startsWith('songbook-') || catalogIds.has(song.id)) continue;
    const dirty = await meta.get(`dirty:${song.id}`);
    if (dirty?.dirty) continue;
    await songs.delete(song.id);
    await meta.delete(`book:${song.id}`);
    await meta.delete(`dirty:${song.id}`);
  }

  await tx.done;
}

function normalizeSong(song: Song): Song {
  const capo = songCapo(song);
  return capo === song.capo ? song : { ...song, capo };
}
