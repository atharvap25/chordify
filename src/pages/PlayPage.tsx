import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Pencil } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MissingState } from '../components/MissingState';
import { StageLyrics } from '../components/StageLyrics';
import { StagePerformanceBar } from '../components/StagePerformanceBar';
import { ThemeToggle } from '../components/ThemeToggle';
import { Button, buttonClass, cn } from '../components/ui';
import { useLibrary } from '../context/LibraryContext';
import { lyricWords } from '../audio/LyricFollower';
import { parseChordPro } from '../lib/chordpro';
import { shiftChordPro, shiftChordSymbol, shiftKey } from '../lib/musicTheory';

export function PlayPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { songsById, setlists, touchPlayed } = useLibrary();
  const song = id ? songsById.get(id) : undefined;
  const [fontSize, setFontSize] = useState(readFontSize);
  const setlistId = params.get('setlist');
  const setlist = setlistId ? setlists.find((item) => item.id === setlistId) : undefined;
  const order = setlist?.songIds.filter((songId) => songsById.has(songId)) ?? [];
  const index = song ? order.indexOf(song.id) : -1;
  const previousId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const inSet = Boolean(setlist) && index >= 0;

  const songId = song?.id ?? null;
  const chartCapo = song?.capo ?? 0;
  const [semitones, setSemitones] = useState(0);
  const [liveCapo, setLiveCapo] = useState(chartCapo);
  const [trackedSong, setTrackedSong] = useState(songId);
  const [cursorIndex, setCursorIndex] = useState(0);
  if (trackedSong !== songId) {
    setTrackedSong(songId);
    setSemitones(0);
    setLiveCapo(chartCapo);
    setCursorIndex(0);
  }
  const [sensitivity, setSensitivity] = useState(() => readStored('chordify.micSensitivity', 55, 0, 100));
  const [scrollOffset, setScrollOffset] = useState(() => readStored('chordify.scrollOffset', 35, 15, 60));
  const [autoScroll, setAutoScroll] = useState(readAutoScroll);
  const previousSong = useRef<string | null | undefined>(undefined);
  const showingThisSong = trackedSong === songId;
  const activeSemitones = showingThisSong ? semitones : 0;
  const activeCapo = showingThisSong ? liveCapo : chartCapo;
  const shapeShift = activeSemitones + chartCapo - activeCapo;
  const rendered = useMemo(() => {
    if (!song) return { body: '', key: '' };
    return shiftChordPro(song.body, shapeShift, song.key || 'C');
  }, [shapeShift, song]);
  const concertKey = song ? shiftKey(song.key || 'C', activeSemitones) || '—' : '—';
  const chart = useMemo(() => parseChordPro(rendered.body), [rendered.body]);
  const chordSymbols = useMemo(() => chart.chords.map((event) => event.chord), [chart]);
  const lyrics = useMemo(() => lyricWords(chart.lines), [chart]);
  const heardSymbols = useMemo(
    () =>
      activeCapo === 0
        ? chordSymbols
        : chordSymbols.map((chord) => shiftChordSymbol(chord, activeCapo, concertKey === '—' ? 'C' : concertKey)),
    [activeCapo, chordSymbols, concertKey],
  );
  const stepChord = useCallback(
    (delta: number) => {
      setCursorIndex((current) => {
        const last = Math.max(0, chordSymbols.length - 1);
        return Math.max(0, Math.min(last, current + delta));
      });
    },
    [chordSymbols.length],
  );

  useEffect(() => {
    writeFontSize(fontSize);
  }, [fontSize]);

  useEffect(() => {
    writeStored('chordify.micSensitivity', sensitivity);
  }, [sensitivity]);

  useEffect(() => {
    writeStored('chordify.scrollOffset', scrollOffset);
  }, [scrollOffset]);

  useEffect(() => {
    writeAutoScroll(autoScroll);
  }, [autoScroll]);

  useEffect(() => {
    const songChanged = previousSong.current !== songId;
    previousSong.current = songId;
    if (songChanged || !autoScroll) return;
    const target = document.querySelector(`#stage-chart [data-chord-index="${cursorIndex}"]`);
    if (!(target instanceof HTMLElement)) return;
    const top = window.scrollY + target.getBoundingClientRect().top - window.innerHeight * (scrollOffset / 100);
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [autoScroll, cursorIndex, scrollOffset, songId]);

  useEffect(() => {
    if (!songId) return;
    void touchPlayed(songId);
  }, [songId, touchPlayed]);

  if (!song) {
    return (
      <MissingState
        title="Song not on this device"
        body="That chart is not in the local songbook. Open the library and pick a song that is saved here."
      />
    );
  }

  function openInSet(songId: string | undefined) {
    if (!songId || !setlist) return;
    void navigate(`/play/${songId}?setlist=${encodeURIComponent(setlist.id)}`);
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-line bg-stage px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-3">
        <div className="mx-auto flex max-w-3xl items-center gap-2 lg:max-w-4xl">
          <Link to="/" aria-label="Back to library" className={buttonClass('ghost', 'icon')}>
            <ArrowLeft className="size-4" />
          </Link>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display font-semibold">{song.title}</p>
            <p className="truncate text-xs text-muted">{song.artist || 'Unknown artist'}</p>
          </div>
          <Link to={`/edit/${song.id}`} aria-label="Edit chart" className={buttonClass('ghost', 'icon')}>
            <Pencil className="size-4" />
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main
        className={cn(
          'mx-auto max-w-3xl px-4 pt-5 lg:max-w-4xl lg:pt-8',
          inSet
            ? 'pb-[calc(14rem+env(safe-area-inset-bottom))]'
            : 'pb-[calc(11rem+env(safe-area-inset-bottom))]',
        )}
      >
        <div>
          {rendered.body.trim() ? (
            <StageLyrics
              source={rendered.body}
              fontSize={fontSize}
              cursorIndex={chart.chords.length > 0 ? cursorIndex : null}
              onCursorChange={setCursorIndex}
              scrollOnChange={false}
            />
          ) : (
            <p className="text-muted">
              This chart has no lyrics yet.{' '}
              <Link to={`/edit/${song.id}`} className="font-semibold text-mark">
                Add them in the editor.
              </Link>
            </p>
          )}
        </div>
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-stage px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 lg:max-w-4xl">
          {inSet && setlist ? (
            <div className="flex items-center gap-2">
              <Button disabled={!previousId} onClick={() => openInSet(previousId)}>
                Prev
              </Button>
              <p className="min-w-0 flex-1 truncate text-center text-sm text-muted">
                {setlist.name} · {index + 1} of {order.length}
                {nextId ? ` · Next ${songsById.get(nextId)?.title ?? ''}` : ''}
              </p>
              <Button disabled={!nextId} onClick={() => openInSet(nextId)}>
                Next
              </Button>
            </div>
          ) : null}
          <StagePerformanceBar
            chords={chordSymbols}
            listenChords={heardSymbols}
            index={cursorIndex}
            onIndex={setCursorIndex}
            onStep={stepChord}
            semitones={activeSemitones}
            onTranspose={(delta) => setSemitones((value) => Math.max(-6, Math.min(6, value + delta)))}
            soundingKey={concertKey}
            capo={activeCapo}
            chartCapo={chartCapo}
            onCapo={(next) => setLiveCapo(Math.max(0, Math.min(11, next)))}
            fontSize={fontSize}
            onChangeFont={setFontSize}
            sensitivity={sensitivity}
            onSensitivity={setSensitivity}
            scrollOffset={scrollOffset}
            onScrollOffset={setScrollOffset}
            autoScroll={autoScroll}
            onAutoScroll={setAutoScroll}
            lyrics={lyrics}
            songId={song.id}
            songTitle={song.title}
          />
        </div>
      </footer>
    </div>
  );
}

function readAutoScroll(): boolean {
  try {
    const raw = localStorage.getItem('chordify.autoScroll');
    if (raw == null) return true;
    return raw !== 'off';
  } catch {
    return true;
  }
}

function writeAutoScroll(enabled: boolean): void {
  try {
    localStorage.setItem('chordify.autoScroll', enabled ? 'on' : 'off');
  } catch {
    // Private mode can block storage. The choice still applies for this visit.
  }
}

function readStored(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? Number(raw) : fallback;
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Private mode can block storage. The setting still applies for this visit.
  }
}

function readFontSize(): number {
  try {
    const raw = localStorage.getItem('chordify.fontSize');
    const value = raw ? Number(raw) : 26;
    if (!Number.isFinite(value)) return 26;
    return Math.min(52, Math.max(18, Math.round(value)));
  } catch {
    return 26;
  }
}

function writeFontSize(fontSize: number): void {
  try {
    localStorage.setItem('chordify.fontSize', String(fontSize));
  } catch {
    // Private mode can block storage. The size still applies for this visit.
  }
}
