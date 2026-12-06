import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, ListMusic, Play, Trash } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLibrary } from '../context/LibraryContext';
import { formatKey } from '../lib/format';
import type { Setlist, Song } from '../types';
import { Button, ConfirmDialog, Modal, buttonClass, cn, fieldClass } from './ui';

export function SetlistBoard({ query }: { query: string }) {
  const { setlists, songs, songsById, createSetlist, saveSetlist, deleteSetlist, notify } = useLibrary();
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const needle = query.trim().toLowerCase();

  const visible = useMemo(() => {
    return setlists
      .filter((setlist) => {
        if (!needle) return true;
        if (setlist.name.toLowerCase().includes(needle)) return true;
        return setlist.songIds.some((id) => {
          const song = songsById.get(id);
          if (!song) return false;
          return `${song.title} ${song.artist} ${song.key} capo ${song.capo}`.toLowerCase().includes(needle);
        });
      })
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }, [needle, setlists, songsById]);

  async function onCreate() {
    const next = name.trim();
    if (!next || creating) return;
    setCreating(true);
    try {
      await createSetlist(next);
      setName('');
      notify('Setlist saved on this device.');
    } catch {
      notify('Could not create that setlist.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-4">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void onCreate();
        }}
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Saturday night"
          aria-label="New setlist name"
          className={fieldClass}
        />
        <Button variant="primary" type="submit" disabled={name.trim().length === 0 || creating}>
          Add set
        </Button>
      </form>
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-surface px-6 py-10 text-center text-sm leading-6 text-muted">
          {setlists.length === 0 ? (
            <>
              <ListMusic className="mx-auto mb-3 size-8 text-mark" aria-hidden="true" />
              <p className="font-display text-lg font-semibold text-lyric">No setlists yet</p>
              <p className="mx-auto mt-1 max-w-sm">Group songs into a set. The order here is the order on stage.</p>
            </>
          ) : (
            'No setlists match that search.'
          )}
        </div>
      ) : (
        visible.map((setlist) => (
          <SetlistCard
            key={setlist.id}
            setlist={setlist}
            songs={songs}
            songsById={songsById}
            onSave={saveSetlist}
            onDelete={deleteSetlist}
            onError={() => notify('Could not update that setlist.')}
          />
        ))
      )}
    </div>
  );
}

function SetlistCard({
  setlist,
  songs,
  songsById,
  onSave,
  onDelete,
  onError,
}: {
  setlist: Setlist;
  songs: Song[];
  songsById: Map<string, Song>;
  onSave: (setlist: Setlist) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onError: () => void;
}) {
  const [name, setName] = useState(setlist.name);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const playable = setlist.songIds.filter((id) => songsById.has(id));
  const firstId = playable[0];

  async function commitName() {
    const next = name.trim();
    if (!next || next === setlist.name) {
      setName(setlist.name);
      return;
    }
    try {
      await onSave({ ...setlist, name: next, updatedAt: Date.now() });
    } catch {
      setName(setlist.name);
      onError();
    }
  }

  async function move(index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= setlist.songIds.length) return;
    const songIds = setlist.songIds.slice();
    const [item] = songIds.splice(index, 1);
    if (!item) return;
    songIds.splice(nextIndex, 0, item);
    try {
      await onSave({ ...setlist, songIds, updatedAt: Date.now() });
    } catch {
      onError();
    }
  }

  async function removeSongId(songId: string) {
    try {
      await onSave({
        ...setlist,
        songIds: setlist.songIds.filter((id) => id !== songId),
        updatedAt: Date.now(),
      });
    } catch {
      onError();
    }
  }

  async function toggleSong(songId: string) {
    const songIds = setlist.songIds.includes(songId)
      ? setlist.songIds.filter((id) => id !== songId)
      : [...setlist.songIds, songId];
    try {
      await onSave({ ...setlist, songIds, updatedAt: Date.now() });
    } catch {
      onError();
    }
  }

  const filteredSongs = songs
    .filter((song) => {
      const needle = pickerQuery.trim().toLowerCase();
      if (!needle) return true;
      return `${song.title} ${song.artist} ${song.key} capo ${song.capo}`.toLowerCase().includes(needle);
    })
    .sort((left, right) => left.title.localeCompare(right.title, undefined, { sensitivity: 'base' }));

  return (
    <article className="rounded-2xl border border-line bg-surface p-4 transition-colors duration-200">
      <div className="flex items-start gap-3">
        <ListMusic className="mt-3 size-4 shrink-0 text-mark" />
        <input
          value={name}
          aria-label="Setlist name"
          onChange={(event) => setName(event.target.value)}
          onBlur={() => void commitName()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          className="h-11 min-w-0 flex-1 rounded-xl border border-transparent bg-transparent px-2 font-display text-lg font-semibold hover:border-line focus:border-line focus:bg-stage"
        />
        <Button size="icon" aria-label={`Delete ${setlist.name}`} onClick={() => setConfirmDelete(true)}>
          <Trash className="size-4" />
        </Button>
      </div>
      <p className="mt-1 pl-9 text-sm text-muted">
        {playable.length === 0 ? 'No songs yet' : `${playable.length} song${playable.length === 1 ? '' : 's'}`}
      </p>
      <ol className="mt-4 space-y-2">
        {setlist.songIds.map((songId, index) => {
          const song = songsById.get(songId);
          return (
            <li key={`${songId}-${index}`} className="flex items-center gap-2 rounded-xl border border-line bg-stage px-2 py-2 transition-colors duration-200">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{song?.title ?? 'Missing chart'}</p>
                <p className="truncate text-xs text-muted">{song ? song.artist || 'Unknown artist' : 'Removed from the library'}</p>
              </div>
              <Button size="icon" aria-label="Move earlier" disabled={index === 0} onClick={() => void move(index, -1)}>
                <ChevronUp className="size-4" />
              </Button>
              <Button size="icon" aria-label="Move later" disabled={index === setlist.songIds.length - 1} onClick={() => void move(index, 1)}>
                <ChevronDown className="size-4" />
              </Button>
              {song ? (
                <Link
                  to={`/play/${song.id}?setlist=${encodeURIComponent(setlist.id)}`}
                  aria-label={`Play ${song.title}`}
                  className={buttonClass('ghost', 'icon')}
                >
                  <Play className="size-4" />
                </Link>
              ) : null}
              <Button size="icon" aria-label="Remove from set" onClick={() => void removeSongId(songId)}>
                <Trash className="size-4" />
              </Button>
            </li>
          );
        })}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => setPickerOpen(true)}>Add song</Button>
        {firstId ? (
          <Link to={`/play/${firstId}?setlist=${encodeURIComponent(setlist.id)}`} className={buttonClass('primary', 'sm')}>
            <Play className="size-4" />
            Play set
          </Link>
        ) : null}
      </div>
      <Modal open={pickerOpen} title={`Add to ${setlist.name}`} onClose={() => setPickerOpen(false)}>
        <input
          value={pickerQuery}
          onChange={(event) => setPickerQuery(event.target.value)}
          placeholder="Search songs"
          aria-label="Search songs to add"
          className={fieldClass}
        />
        <ul className="mt-3 max-h-80 space-y-2 overflow-auto">
          {filteredSongs.length === 0 ? <li className="py-6 text-sm text-muted">No songs to add.</li> : null}
          {filteredSongs.map((song) => {
            const added = setlist.songIds.includes(song.id);
            return (
              <li key={song.id}>
                <button
                  type="button"
                  onClick={() => void toggleSong(song.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-stage px-3 py-3 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{song.title}</span>
                    <span className="block truncate text-sm text-muted">{song.artist || 'Unknown artist'}</span>
                  </span>
                  <span className={cn('font-mono text-sm', added ? 'text-mark' : 'text-muted')}>
                    {added ? 'Added' : formatKey(song)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete setlist?"
        body={`“${setlist.name}” will be removed from this device. The songs stay in your library.`}
        confirmLabel="Delete set"
        danger
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void onDelete(setlist.id).catch(onError);
        }}
      />
    </article>
  );
}
