import { useRef, useState } from 'react';
import { Download, Guitar, Plus, Search, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SetlistBoard } from '../components/SetlistBoard';
import { Button, buttonClass, cn, fieldClass } from '../components/ui';
import { useLibrary } from '../context/LibraryContext';
import { compareTitles, formatKey, formatPlayed } from '../lib/format';

type LibraryTab = 'songs' | 'setlists';

export function LibraryPage() {
  const { songs } = useLibrary();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<LibraryTab>('songs');
  const needle = query.trim().toLowerCase();
  const visibleSongs = songs
    .filter((song) => {
      if (!needle) return true;
      return `${song.title} ${song.artist} ${song.key} capo ${song.capo}`.toLowerCase().includes(needle);
    })
    .sort((left, right) => compareTitles(left.title, right.title) || compareTitles(left.artist, right.artist));

  return (
    <div className="mx-auto min-h-dvh max-w-3xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-11 place-items-center rounded-xl border border-line bg-surface">
            <Guitar className="size-5 text-mark" />
          </div>
          <div>
            <h1 className="font-display text-xl font-semibold leading-none">Chordify</h1>
            <p className="mt-1 text-sm text-muted">Offline stage charts</p>
          </div>
        </div>
        <BackupActions />
      </header>

      <div className="relative mt-6">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          type="search"
          placeholder="Search songs, artists, or keys"
          aria-label="Search songs, artists, or keys"
          className={cn(fieldClass, 'pl-10')}
        />
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="grid flex-1 grid-cols-2 rounded-xl border border-line bg-surface p-1" role="tablist" aria-label="Library">
          <TabButton active={tab === 'songs'} onClick={() => setTab('songs')}>
            Songs
          </TabButton>
          <TabButton active={tab === 'setlists'} onClick={() => setTab('setlists')}>
            Setlists
          </TabButton>
        </div>
        <Link to="/edit" className={buttonClass('primary', 'sm')}>
          <Plus className="size-4" />
          New song
        </Link>
      </div>

      {tab === 'songs' ? (
        <section className="mt-4 space-y-3" aria-label="Songs">
          <p className="text-sm text-muted">
            {visibleSongs.length} {visibleSongs.length === 1 ? 'song' : 'songs'}
          </p>
          {visibleSongs.length === 0 ? (
            <div className="rounded-2xl border border-line bg-surface px-4 py-8 text-sm leading-6 text-muted">
              {songs.length === 0
                ? 'No songs on this device yet. Add a chart and it stays here, offline.'
                : 'No songs match that search.'}
            </div>
          ) : (
            visibleSongs.map((song) => (
              <article key={song.id} className="rounded-2xl border border-line bg-surface p-4">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate font-display text-lg font-semibold">
                      <Link to={`/play/${song.id}`} className="hover:text-mark">
                        {song.title}
                      </Link>
                    </h2>
                    <p className="mt-1 truncate text-sm text-muted">{song.artist || 'Unknown artist'}</p>
                  </div>
                  <span className="rounded-lg border border-line bg-stage px-2 py-1 font-mono text-sm text-mark">
                    {formatKey(song)}
                  </span>
                </div>
                <div className="mt-4 flex items-center justify-between gap-3">
                  <p className="text-sm text-muted">{formatPlayed(song.lastPlayedAt)}</p>
                  <div className="flex gap-2">
                    <Link to={`/edit/${song.id}`} className={buttonClass('ghost', 'sm')}>
                      Edit
                    </Link>
                    <Link to={`/play/${song.id}`} className={buttonClass('primary', 'sm')}>
                      Play
                    </Link>
                  </div>
                </div>
              </article>
            ))
          )}
        </section>
      ) : (
        <section className="mt-4" aria-label="Setlists">
          <SetlistBoard query={query} />
        </section>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'h-10 rounded-lg text-sm font-semibold',
        active ? 'bg-stage text-lyric' : 'text-muted',
      )}
    >
      {children}
    </button>
  );
}

function BackupActions() {
  const inputRef = useRef<HTMLInputElement>(null);
  const { exportBackup, importBackup, notify } = useLibrary();

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const result = await importBackup(file);
      const songCount = result.songsAdded + result.songsUpdated;
      const setlistCount = result.setlistsAdded + result.setlistsUpdated;
      notify(`Imported ${songCount} songs and ${setlistCount} setlists.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not import that backup.');
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => inputRef.current?.click()}>
        <Upload className="size-4" />
        Import Backup (JSON)
      </Button>
      <Button onClick={exportBackup}>
        <Download className="size-4" />
        Export Backup (JSON)
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="Import backup JSON"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          void onFile(file);
        }}
      />
    </div>
  );
}
