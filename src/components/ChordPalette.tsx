import { useEffect, useState, type FormEvent } from 'react';
import { CHORD_GROUPS, isChordSymbol, normalizeChord } from '../lib/chords';
import { cn } from './ui';

export function ChordPalette({
  activeChord,
  selectionKey,
  disabled,
  onPlace,
  onClear,
}: {
  activeChord: string | null;
  selectionKey: number | null;
  disabled: boolean;
  onPlace: (chord: string) => void;
  onClear: () => void;
}) {
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
  }, [selectionKey]);

  function place(raw: string) {
    const chord = normalizeChord(raw);
    if (!isChordSymbol(chord)) {
      setError('Use a chord like Am, F#m7, or D/F#.');
      return;
    }
    setError(null);
    onPlace(chord);
  }

  function onCustom(event: FormEvent) {
    event.preventDefault();
    place(custom);
  }

  return (
    <div className="rounded-2xl border border-line bg-surface p-3 shadow-[0_-12px_32px_rgba(16,17,20,0.18)]">
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {disabled ? 'Tap a word, then pick a chord.' : `On this word: ${activeChord ?? 'no chord'}`}
        </p>
        {activeChord ? (
          <button type="button" className="text-sm font-semibold text-mark" onClick={onClear}>
            Clear
          </button>
        ) : null}
      </div>
      <div className="max-h-[18dvh] space-y-3 overflow-auto pr-1 lg:max-h-[42dvh]">
        {CHORD_GROUPS.map((group) => (
          <div key={group.label}>
            <p className="mb-2 text-xs tracking-[0.14em] text-faint uppercase">{group.label}</p>
            <div className="flex flex-wrap gap-2">
              {group.chords.map((chord) => (
                <button
                  key={chord}
                  type="button"
                  disabled={disabled}
                  onClick={() => place(chord)}
                  className={cn(
                    'h-11 min-w-11 rounded-lg border px-2 font-mono text-sm touch-manipulation transition-colors duration-200 disabled:opacity-40',
                    activeChord === chord
                      ? 'border-mark bg-mark/15 text-mark'
                      : 'border-line bg-stage text-lyric hover:border-mark',
                  )}
                >
                  {chord}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <form onSubmit={onCustom} className="mt-3 flex gap-2">
        <input
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
          placeholder="Custom chord"
          aria-label="Custom chord"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-stage px-3 font-mono text-base text-lyric placeholder:text-faint"
        />
        <button
          type="submit"
          disabled={disabled || custom.trim().length === 0}
          className="h-11 rounded-xl bg-mark px-4 text-sm font-semibold text-ink transition-colors duration-200 disabled:opacity-40"
        >
          Place
        </button>
      </form>
      {error ? <p className="mt-2 text-sm text-muted">{error}</p> : null}
    </div>
  );
}
