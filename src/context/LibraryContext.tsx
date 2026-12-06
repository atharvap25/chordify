import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { downloadBackup, parseBackup } from '../lib/backup';
import {
  importEntries,
  loadLibrary,
  markPlayed,
  persistSetlist,
  persistSong,
  removeSetlist,
  removeSong,
} from '../lib/db';
import { createId } from '../lib/id';
import type { ImportCounts, Setlist, Song } from '../types';
interface LibraryValue {
  songs: Song[];
  setlists: Setlist[];
  songsById: Map<string, Song>;
  notify: (message: string) => void;
  saveSong: (song: Song) => Promise<void>;
  deleteSong: (id: string) => Promise<void>;
  touchPlayed: (id: string) => Promise<void>;
  createSetlist: (name: string) => Promise<void>;
  saveSetlist: (setlist: Setlist) => Promise<void>;
  deleteSetlist: (id: string) => Promise<void>;
  exportBackup: () => void;
  importBackup: (file: File) => Promise<ImportCounts>;
}

const LibraryContext = createContext<LibraryValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [songs, setSongs] = useState<Song[]>([]);
  const [setlists, setSetlists] = useState<Setlist[]>([]);
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current != null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadLibrary()
      .then((data) => {
        if (cancelled) return;
        setSongs(data.songs);
        setSetlists(data.setlists);
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setBootError('Could not open the songbook in this browser.');
        setReady(true);
      });
    return () => {
      cancelled = true;
      if (toastTimer.current != null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const saveSong = useCallback(async (song: Song) => {
    await persistSong(song);
    setSongs((prev) => {
      const index = prev.findIndex((item) => item.id === song.id);
      if (index === -1) return [...prev, song];
      const next = prev.slice();
      next[index] = song;
      return next;
    });
  }, []);

  const deleteSong = useCallback(async (id: string) => {
    await removeSong(id);
    const now = Date.now();
    setSongs((prev) => prev.filter((song) => song.id !== id));
    setSetlists((prev) =>
      prev.map((setlist) =>
        setlist.songIds.includes(id)
          ? { ...setlist, songIds: setlist.songIds.filter((songId) => songId !== id), updatedAt: now }
          : setlist,
      ),
    );
  }, []);

  const touchPlayed = useCallback(async (id: string) => {
    const next = await markPlayed(id, Date.now());
    if (!next) return;
    setSongs((prev) => prev.map((song) => (song.id === id ? next : song)));
  }, []);

  const createSetlist = useCallback(async (name: string) => {
    const now = Date.now();
    const setlist: Setlist = {
      id: createId(),
      name: name.trim(),
      songIds: [],
      createdAt: now,
      updatedAt: now,
    };
    await persistSetlist(setlist);
    setSetlists((prev) => [setlist, ...prev]);
  }, []);

  const saveSetlist = useCallback(async (setlist: Setlist) => {
    await persistSetlist(setlist);
    setSetlists((prev) => {
      const index = prev.findIndex((item) => item.id === setlist.id);
      if (index === -1) return [...prev, setlist];
      const next = prev.slice();
      next[index] = setlist;
      return next;
    });
  }, []);

  const deleteSetlist = useCallback(async (id: string) => {
    await removeSetlist(id);
    setSetlists((prev) => prev.filter((setlist) => setlist.id !== id));
  }, []);

  const exportBackup = useCallback(() => {
    downloadBackup(songs, setlists);
    notify('Backup downloaded.');
  }, [notify, setlists, songs]);

  const importBackup = useCallback(async (file: File) => {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      throw new Error('That file is not valid JSON.');
    }
    const backup = parseBackup(parsed);
    const counts = await importEntries(backup.songs, backup.setlists);
    const data = await loadLibrary();
    setSongs(data.songs);
    setSetlists(data.setlists);
    return counts;
  }, []);

  const songsById = useMemo(() => new Map(songs.map((song) => [song.id, song])), [songs]);

  const value = useMemo<LibraryValue>(
    () => ({
      songs,
      setlists,
      songsById,
      notify,
      saveSong,
      deleteSong,
      touchPlayed,
      createSetlist,
      saveSetlist,
      deleteSetlist,
      exportBackup,
      importBackup,
    }),
    [
      songs,
      setlists,
      songsById,
      notify,
      saveSong,
      deleteSong,
      touchPlayed,
      createSetlist,
      saveSetlist,
      deleteSetlist,
      exportBackup,
      importBackup,
    ],
  );

  if (!ready || bootError) {
    return (
      <div className="grid min-h-dvh place-items-center px-6">
        <p className="text-sm text-muted">{bootError ?? 'Opening your songbook…'}</p>
      </div>
    );
  }

  return (
    <LibraryContext.Provider value={value}>
      {children}
      {toast ? (
        <div className="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-[70] flex justify-center px-4">
          <p
            key={toast}
            role="status"
            className="toast-in rounded-2xl border border-line bg-surface-2 px-4 py-3 text-sm font-medium text-lyric shadow-[0_12px_40px_rgba(16,17,20,0.28)]"
          >
            {toast}
          </p>
        </div>
      ) : null}
    </LibraryContext.Provider>
  );
}

export function useLibrary(): LibraryValue {
  const value = useContext(LibraryContext);
  if (!value) throw new Error('useLibrary must be used within LibraryProvider');
  return value;
}
