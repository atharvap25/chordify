import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Trash } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChordPalette } from '../components/ChordPalette';
import { StageLyrics } from '../components/StageLyrics';
import { MissingState } from '../components/MissingState';
import { ThemeToggle } from '../components/ThemeToggle';
import { Button, ConfirmDialog, StepControl, TextField, cn } from '../components/ui';
import { useLibrary } from '../context/LibraryContext';
import { readCapo, writeCapoDirective } from '../lib/capo';
import { KEYS, isChordSymbol, normalizeChord } from '../lib/chords';
import { chordBeforeWord, clearChord, normalizeNewlines, placeChord, snippetAround } from '../lib/chordpro';
import { transposeChordPro } from '../lib/musicTheory';
import { createId } from '../lib/id';
import type { Song } from '../types';

type EditorPanel = 'source' | 'tag';

interface Draft {
  title: string;
  artist: string;
  key: string;
  capo: number;
  body: string;
}

export function EditorPage() {
  const { id } = useParams();
  const { songsById } = useLibrary();
  if (id && !songsById.has(id)) {
    return (
      <MissingState
        title="Song not on this device"
        body="That chart is not in the local songbook. It may have been deleted, or it lives on another phone."
      />
    );
  }
  return <EditorForm key={id ?? 'new'} song={id ? (songsById.get(id) ?? null) : null} />;
}

function EditorForm({ song }: { song: Song | null }) {
  const navigate = useNavigate();
  const { saveSong, deleteSong, notify } = useLibrary();
  const initial = draftFrom(song);
  const [title, setTitle] = useState(initial.title);
  const [artist, setArtist] = useState(initial.artist);
  const [key, setKey] = useState(initial.key);
  const [capo, setCapo] = useState(initial.capo);
  const [body, setBody] = useState(initial.body);
  const [baseline, setBaseline] = useState<Draft>(initial);
  const [panel, setPanel] = useState<EditorPanel>('source');
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const listId = 'song-keys';

  const dirty =
    title !== baseline.title ||
    artist !== baseline.artist ||
    key !== baseline.key ||
    capo !== baseline.capo ||
    body !== baseline.body;

  useEffect(() => {
    if (!dirty) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  const selectedWord = useMemo(() => {
    if (selected == null) return null;
    const lines = body.split('\n');
    let offset = 0;
    for (const line of lines) {
      const pattern = /\[([^\]]*)\]|([^\s[\]]+)/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(line))) {
        if (!match[2]) continue;
        const start = offset + match.index;
        if (start === selected) return { start, end: start + match[2].length, text: match[2] };
      }
      offset += line.length + 1;
    }
    return null;
  }, [body, selected]);

  function requestLeave() {
    if (dirty) setLeaveOpen(true);
    else navigate('/');
  }

  function applyChord(chord: string) {
    if (selected == null) return;
    const next = placeChord(body, selected, chord);
    setSelected(selected + next.length - body.length);
    setBody(next);
  }

  function removeChord() {
    if (selected == null) return;
    const next = clearChord(body, selected);
    setSelected(selected + next.length - body.length);
    setBody(next);
  }

  function applyCapo(nextCapo: number) {
    const next = readCapo(nextCapo);
    setCapo(next);
    setBody((current) => writeCapoDirective(current, next));
  }

  function shiftKey(steps: number) {
    const next = transposeChordPro(body, steps, key.trim() || 'C');
    setBody(normalizeNewlines(next.body));
    setKey(next.key);
    setSelected(null);
  }

  function insertChord(chord: string) {
    const token = `[${chord}]`;
    const field = bodyRef.current;
    const start = field?.selectionStart ?? body.length;
    const end = field?.selectionEnd ?? start;
    const next = normalizeNewlines(body.slice(0, start) + token + body.slice(end));
    setSelected(null);
    setBody(next);
    const caret = start + token.length;
    requestAnimationFrame(() => {
      const node = bodyRef.current;
      if (!node) return;
      node.focus();
      const pos = Math.min(caret, node.value.length);
      node.setSelectionRange(pos, pos);
    });
  }

  async function onSave() {
    const nextTitle = title.trim();
    if (!nextTitle || saving) return;
    const now = Date.now();
    const nextKey = key.trim() || 'C';
    const nextBody = normalizeNewlines(writeCapoDirective(body, capo));
    const next: Song = {
      id: song?.id ?? createId(),
      title: nextTitle,
      artist: artist.trim(),
      key: nextKey,
      capo,
      body: nextBody,
      createdAt: song?.createdAt ?? now,
      updatedAt: now,
      lastPlayedAt: song?.lastPlayedAt ?? null,
    };
    setSaving(true);
    try {
      await saveSong(next);
      const saved = { title: next.title, artist: next.artist, key: next.key, capo: next.capo, body: next.body };
      setTitle(saved.title);
      setArtist(saved.artist);
      setKey(saved.key);
      setCapo(saved.capo);
      setBody(saved.body);
      setBaseline(saved);
      notify('Song saved on this device.');
      if (!song) navigate(`/edit/${next.id}`, { replace: true });
    } catch {
      notify('Could not save this song.');
    } finally {
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!song) return;
    try {
      await deleteSong(song.id);
      navigate('/');
    } catch {
      notify('Could not delete this song.');
    }
  }

  return (
    <div className={cn('min-h-dvh', panel === 'tag' && 'max-lg:flex max-lg:h-dvh max-lg:flex-col max-lg:overflow-hidden')}>
      <header className="sticky top-0 z-20 shrink-0 border-b border-line bg-stage px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="mx-auto flex max-w-6xl items-center gap-2">
          <Button size="icon" aria-label="Back to library" onClick={requestLeave}>
            <ArrowLeft className="size-4" />
          </Button>
          <h1 className="min-w-0 flex-1 truncate font-display text-lg font-semibold">
            {song ? 'Edit song' : 'New song'}
          </h1>
          {song ? (
            <Button size="icon" aria-label="Delete song" onClick={() => setDeleteOpen(true)}>
              <Trash className="size-4" />
            </Button>
          ) : null}
          <ThemeToggle />
          <Button variant="primary" disabled={!dirty || title.trim().length === 0 || saving} onClick={() => void onSave()}>
            {saving ? 'Saving' : 'Save'}
          </Button>
        </div>
      </header>

      <main
        className={cn(
          'mx-auto max-w-6xl px-4 py-5 pb-[max(2rem,env(safe-area-inset-bottom))]',
          panel === 'tag' && 'max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col max-lg:overflow-hidden max-lg:py-3 max-lg:pb-3',
        )}
      >
        <div className="grid shrink-0 grid-cols-2 gap-3 sm:gap-4">
          <TextField
            label="Title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Song title"
            autoCapitalize="words"
            autoComplete="off"
          />
          <TextField
            label="Artist"
            value={artist}
            onChange={(event) => setArtist(event.target.value)}
            placeholder="Artist"
            autoCapitalize="words"
            autoComplete="off"
          />
        </div>
        <div className="mt-4 flex shrink-0 flex-wrap items-end gap-3">
          <div className="w-full max-w-xs">
            <TextField
              label="Key"
              value={key}
              list={listId}
              onChange={(event) => setKey(event.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="font-mono"
            />
            <datalist id={listId}>
              {KEYS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>
          <StepControl
            label="Capo"
            value={String(capo)}
            decreaseLabel="Capo down one fret"
            increaseLabel="Capo up one fret"
            decreaseDisabled={capo <= 0}
            increaseDisabled={capo >= 11}
            onDecrease={() => applyCapo(capo - 1)}
            onIncrease={() => applyCapo(capo + 1)}
          />
          <div className="flex items-center gap-2">
            <Button aria-label="Transpose down a semitone" onClick={() => shiftKey(-1)}>
              −1
            </Button>
            <Button aria-label="Transpose up a semitone" onClick={() => shiftKey(1)}>
              +1
            </Button>
          </div>
        </div>

        <div className="mt-5 grid shrink-0 grid-cols-2 rounded-xl border border-line bg-surface p-1 lg:hidden" role="tablist" aria-label="Editor mode">
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'source'}
            onClick={() => setPanel('source')}
            className={cn('h-11 rounded-lg text-sm font-semibold transition-colors duration-200', panel === 'source' ? 'bg-stage text-lyric' : 'text-muted')}
          >
            Source
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'tag'}
            onClick={() => setPanel('tag')}
            className={cn('h-11 rounded-lg text-sm font-semibold transition-colors duration-200', panel === 'tag' ? 'bg-stage text-lyric' : 'text-muted')}
          >
            Tag mode
          </button>
        </div>

        <div className={cn('mt-4 grid items-start gap-4 lg:grid-cols-2', panel === 'tag' && 'max-lg:min-h-0 max-lg:flex-1')}>
          <section className={cn(panel === 'tag' && 'max-lg:hidden')}>
            <p className="mb-2 text-sm text-muted">ChordPro lyrics</p>
            <ChordInsertBar onInsert={insertChord} />
            <label className="block" htmlFor="chordpro-body">
              <span className="sr-only">ChordPro lyrics</span>
              <textarea
                ref={bodyRef}
                id="chordpro-body"
                value={body}
                onChange={(event) => {
                  const next = normalizeNewlines(event.target.value);
                  setBody(next);
                  if (next !== event.target.value) setSelected(null);
                }}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                placeholder={'[C]Sing the [G]line and [Am]place a [F]chord'}
                className="min-h-[24rem] w-full resize-y rounded-2xl border border-line bg-stage p-4 font-mono text-base leading-relaxed text-lyric transition-colors duration-200 placeholder:text-faint"
              />
            </label>
          </section>
          <section
            className={cn(
              'lg:space-y-3',
              panel === 'source' && 'max-lg:hidden',
              panel === 'tag' && 'max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col max-lg:gap-3',
            )}
          >
            <div className="rounded-2xl border border-line bg-surface p-4 max-lg:min-h-0 max-lg:flex-1 max-lg:overflow-auto">
              <p className="mb-3 text-sm text-muted">Tap a word to drop a chord in front of it.</p>
              <StageLyrics
                source={body}
                fontSize={18}
                selectedStart={selected}
                onSelectWord={setSelected}
                emptyLabel="Paste plain lyrics in Source, switch to Tag mode, then tap a word."
              />
              {selectedWord ? (
                <p className="mt-4 font-mono text-xs leading-5 break-all text-muted">
                  {snippetAround(body, selectedWord.start, selectedWord.end)}
                </p>
              ) : null}
            </div>
            <div className="max-lg:shrink-0">
              <ChordPalette
                activeChord={selected == null ? null : chordBeforeWord(body, selected)}
                selectionKey={selected}
                disabled={selected == null}
                onPlace={applyChord}
                onClear={removeChord}
              />
            </div>
          </section>
        </div>
      </main>

      <ConfirmDialog
        open={leaveOpen}
        title="Discard unsaved changes?"
        body="This chart has edits that are not saved on this device yet."
        confirmLabel="Discard"
        danger
        onClose={() => setLeaveOpen(false)}
        onConfirm={() => navigate('/')}
      />
      <ConfirmDialog
        open={deleteOpen}
        title="Delete song?"
        body={song ? `“${song.title}” will be removed from this device and from any setlists.` : ''}
        confirmLabel="Delete song"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => void onDelete()}
      />
    </div>
  );
}

function draftFrom(song: Song | null): Draft {
  return {
    title: song?.title ?? '',
    artist: song?.artist ?? '',
    key: song?.key || 'C',
    capo: song?.capo ?? 0,
    body: song?.body ?? '',
  };
}

const QUICK_CHORDS = ['C', 'G', 'D', 'A', 'E', 'F', 'Am', 'Em', 'Dm', 'G7'];

function ChordInsertBar({ onInsert }: { onInsert: (chord: string) => void }) {
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);

  function place(raw: string) {
    const chord = normalizeChord(raw);
    if (!isChordSymbol(chord)) {
      setError('Use a chord like Am, F#m7, or D/F#.');
      return;
    }
    setError(null);
    onInsert(chord);
  }

  function onCustom(event: FormEvent) {
    event.preventDefault();
    place(custom);
    setCustom('');
  }

  return (
    <div className="mb-2">
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {QUICK_CHORDS.map((chord) => (
          <button
            key={chord}
            type="button"
            onClick={() => place(chord)}
            className="h-11 min-w-11 shrink-0 rounded-lg border border-line bg-stage px-2 font-mono text-sm text-lyric transition-colors duration-200 hover:border-mark"
          >
            {chord}
          </button>
        ))}
        <form onSubmit={onCustom} className="flex shrink-0 gap-2">
          <input
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            placeholder="Custom"
            aria-label="Custom chord to insert"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="h-11 w-28 rounded-lg border border-line bg-stage px-3 font-mono text-base text-lyric placeholder:text-faint"
          />
          <button
            type="submit"
            disabled={custom.trim().length === 0}
            className="h-11 rounded-lg bg-mark px-3 text-sm font-semibold text-ink transition-colors duration-200 disabled:opacity-40"
          >
            Insert
          </button>
        </form>
      </div>
      {error ? <p className="mt-1 text-sm text-muted">{error}</p> : null}
    </div>
  );
}
