import { useEffect, useMemo, useRef } from 'react';
import { parseChordPro, type LyricLine, type WordToken } from '../lib/chordpro';
import { cn } from './ui';

export function StageLyrics({
  source,
  fontSize,
  cursorIndex = null,
  onCursorChange,
  selectedStart = null,
  onSelectWord,
  scrollOnChange = true,
  emptyLabel = 'No lyrics yet.',
}: {
  source: string;
  fontSize: number;
  cursorIndex?: number | null;
  onCursorChange?: (chordIndex: number) => void;
  selectedStart?: number | null;
  onSelectWord?: (start: number) => void;
  scrollOnChange?: boolean;
  emptyLabel?: string;
}) {
  const chart = useMemo(() => parseChordPro(source), [source]);
  const rootRef = useRef<HTMLDivElement>(null);
  const skipScroll = useRef(true);
  const hasContent = chart.lines.some(
    (line) => line.kind === 'section' || (line.kind === 'lyrics' && line.words.some((word) => word.chord || word.text)),
  );

  useEffect(() => {
    if (!scrollOnChange || cursorIndex == null) return;
    if (skipScroll.current) {
      skipScroll.current = false;
      return;
    }
    const target = rootRef.current?.querySelector(`[data-chord-index="${cursorIndex}"]`);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }, [cursorIndex, scrollOnChange]);

  if (!hasContent) {
    return <p className="text-sm leading-6 text-muted">{emptyLabel}</p>;
  }

  return (
    <div ref={rootRef} id="stage-chart" className="space-y-5 leading-snug" style={{ fontSize }}>
      {chart.lines.map((line, lineIndex) => {
        if (line.kind === 'blank') return <div key={`blank-${lineIndex}`} className="h-2" />;
        if (line.kind === 'section') {
          return (
            <h3
              key={`section-${lineIndex}`}
              className="pt-1 font-display text-[0.68em] font-semibold tracking-[0.16em] text-mark uppercase"
            >
              {line.label}
            </h3>
          );
        }
        return (
          <div
            key={`line-${lineIndex}`}
            className={cn(
              'flex flex-wrap items-end gap-y-[1em] rounded-lg px-2 py-0.5 transition-colors duration-200',
              lineIsActive(line, cursorIndex) && 'bg-mark/12 shadow-[inset_3px_0_0_var(--accent-active)]',
            )}
            onClick={() => {
              if (!onCursorChange) return;
              const first = line.words.find((word) => word.chordIndex != null);
              if (first?.chordIndex != null) onCursorChange(first.chordIndex);
            }}
          >
            {line.words.map((word, tokenIndex) => (
              <Syllable
                key={`${word.start}-${tokenIndex}`}
                word={word}
                line={line}
                tokenIndex={tokenIndex}
                cursorIndex={cursorIndex}
                selected={onSelectWord != null && word.text.length > 0 && word.start === selectedStart}
                onSelectWord={onSelectWord}
                onCursorChange={onCursorChange}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Syllable({
  word,
  line,
  tokenIndex,
  cursorIndex,
  selected,
  onSelectWord,
  onCursorChange,
}: {
  word: WordToken;
  line: LyricLine;
  tokenIndex: number;
  cursorIndex: number | null;
  selected: boolean;
  onSelectWord?: (start: number) => void;
  onCursorChange?: (chordIndex: number) => void;
}) {
  const interactive = onSelectWord != null || onCursorChange != null;
  const className = 'relative inline-flex max-w-full shrink-0 flex-col items-start rounded-md text-left';
  const gap = word.gapBefore ? '0.42em' : undefined;

  function activate(event: { stopPropagation: () => void }) {
    event.stopPropagation();
    if (onSelectWord && word.text) {
      onSelectWord(word.start);
      return;
    }
    if (!onCursorChange) return;
    const next = chordIndexForTap(line, tokenIndex);
    if (next != null) onCursorChange(next);
  }

  const body = (
    <>
      <span className="relative block h-[1.15em] w-full overflow-visible">
        {word.chord ? (
          <span
            data-chord-index={word.chordIndex ?? undefined}
            className={cn(
              'absolute bottom-0 left-0 origin-bottom-left font-mono text-[0.68em] leading-none whitespace-nowrap transition-colors duration-200',
              badgeClass(word.chordIndex, cursorIndex),
            )}
            style={{ scrollMarginTop: '5.5rem', scrollMarginBottom: '8rem' }}
            aria-current={word.chordIndex != null && word.chordIndex === cursorIndex ? 'true' : undefined}
          >
            {word.chord}
          </span>
        ) : null}
      </span>
      <span
        className="text-lyric whitespace-pre"
        style={word.text ? undefined : { minWidth: `${Math.max(word.chord?.length ?? 1, 2)}ch` }}
      >
        {word.text || '\u00A0'}
      </span>
    </>
  );

  if (interactive && (word.text || onCursorChange)) {
    return (
      <button
        type="button"
        className={cn(className, 'px-0.5 py-1', selected && 'bg-surface-2 ring-1 ring-mark')}
        style={{ marginLeft: gap }}
        aria-pressed={onSelectWord ? selected : undefined}
        onClick={activate}
      >
        {body}
      </button>
    );
  }

  return (
    <span className={className} style={{ marginLeft: gap }}>
      {body}
    </span>
  );
}

function lineIsActive(line: LyricLine, cursorIndex: number | null): boolean {
  if (cursorIndex == null) return false;
  return line.words.some((word) => word.chordIndex === cursorIndex);
}

function badgeClass(chordIndex: number | null, cursorIndex: number | null): string {
  if (chordIndex == null || cursorIndex == null) return 'text-mark';
  if (chordIndex < cursorIndex) return 'text-mark opacity-40';
  if (chordIndex === cursorIndex) {
    return 'z-10 scale-110 rounded-md bg-mark px-1.5 py-0.5 font-bold text-ink shadow-[0_0_18px_color-mix(in_srgb,var(--accent-active)_70%,transparent)]';
  }
  if (chordIndex === cursorIndex + 1) return 'rounded-md border border-mark px-1 text-mark';
  return 'text-mark';
}

function chordIndexForTap(line: LyricLine, tokenIndex: number): number | null {
  const direct = line.words[tokenIndex]?.chordIndex;
  if (direct != null) return direct;
  let previous: number | null = null;
  for (let index = 0; index < line.words.length; index += 1) {
    const chordIndex = line.words[index]?.chordIndex;
    if (chordIndex == null) continue;
    if (index < tokenIndex) previous = chordIndex;
    else return previous ?? chordIndex;
  }
  return previous;
}
