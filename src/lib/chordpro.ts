import { isChordSymbol } from './chords';

export interface WordToken {
  text: string;
  chord: string | null;
  start: number;
  end: number;
  gapBefore: boolean;
  chordIndex: number | null;
}

export interface LyricLine {
  kind: 'lyrics';
  words: WordToken[];
}

export interface SectionLine {
  kind: 'section';
  label: string;
}

export interface BlankLine {
  kind: 'blank';
}

export type DisplayLine = LyricLine | SectionLine | BlankLine;

export interface ChordEvent {
  index: number;
  chord: string;
  lineIndex: number;
  tokenIndex: number;
  section?: string;
}

export interface ChordProChart {
  title?: string;
  artist?: string;
  key?: string;
  capo?: string;
  lines: DisplayLine[];
  chords: ChordEvent[];
}

const CHORD_BEFORE = /\[([^\]\r\n]+)\][ \t]*$/;
const BRACKET_LINE = /^\[([^\]]+)\]$/;
const DIRECTIVE = /^\{([A-Za-z0-9_]+)(?::(.*))?\}$/;

const SECTION_LABELS: Record<string, string> = {
  soc: 'Chorus',
  start_of_chorus: 'Chorus',
  chorus: 'Chorus',
  sob: 'Bridge',
  start_of_bridge: 'Bridge',
  bridge: 'Bridge',
  sov: 'Verse',
  start_of_verse: 'Verse',
  verse: 'Verse',
};

const COMMENT_NAMES = new Set(['comment', 'c', 'ci', 'comment_italic', 'highlight']);

const END_NAMES = new Set([
  'eoc',
  'eov',
  'eob',
  'end_of_chorus',
  'end_of_verse',
  'end_of_bridge',
]);

export function normalizeNewlines(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function parseChordPro(source: string): ChordProChart {
  const text = normalizeNewlines(source);
  const rows = text.split('\n');
  const lines: DisplayLine[] = [];
  const metadata: Pick<ChordProChart, 'title' | 'artist' | 'key' | 'capo'> = {};
  let offset = 0;
  let previousBlank = false;

  for (const row of rows) {
    const parsed = parseRow(row, offset, metadata);
    offset += row.length + 1;
    if (!parsed) continue;
    if (parsed.kind === 'blank') {
      if (previousBlank || lines.length === 0) continue;
      previousBlank = true;
    } else {
      previousBlank = false;
    }
    lines.push(parsed);
  }

  return {
    ...metadata,
    lines,
    chords: indexChords(lines),
  };
}

export function placeChord(source: string, wordStart: number, chord: string): string {
  const clean = chord.trim();
  const before = source.slice(0, wordStart);
  const match = CHORD_BEFORE.exec(before);
  if (match) {
    return `${source.slice(0, match.index)}[${clean}]${source.slice(wordStart)}`;
  }
  return `${before}[${clean}]${source.slice(wordStart)}`;
}

export function clearChord(source: string, wordStart: number): string {
  const before = source.slice(0, wordStart);
  const match = CHORD_BEFORE.exec(before);
  if (!match) return source;
  return source.slice(0, match.index) + source.slice(wordStart);
}

export function chordBeforeWord(source: string, wordStart: number): string | null {
  const match = CHORD_BEFORE.exec(source.slice(0, wordStart));
  return match ? match[1].trim() : null;
}

export function snippetAround(source: string, start: number, end: number): string {
  const from = Math.max(0, start - 24);
  const to = Math.min(source.length, end + 24);
  const text = source.slice(from, to).replaceAll('\n', ' ↵ ');
  return `${from > 0 ? '…' : ''}${text}${to < source.length ? '…' : ''}`;
}

function indexChords(lines: DisplayLine[]): ChordEvent[] {
  const chords: ChordEvent[] = [];
  let section: string | undefined;
  let index = 0;

  lines.forEach((line, lineIndex) => {
    if (line.kind === 'section') {
      section = line.label;
      return;
    }
    if (line.kind !== 'lyrics') return;
    line.words.forEach((word, tokenIndex) => {
      if (!word.chord) return;
      word.chordIndex = index;
      const event: ChordEvent = {
        index,
        chord: word.chord,
        lineIndex,
        tokenIndex,
      };
      if (section) event.section = section;
      chords.push(event);
      index += 1;
    });
  });

  return chords;
}

function parseRow(
  row: string,
  offset: number,
  metadata: Pick<ChordProChart, 'title' | 'artist' | 'key' | 'capo'>,
): DisplayLine | null {
  const trimmed = row.trim();
  if (!trimmed) return { kind: 'blank' };

  if (trimmed.startsWith('#')) {
    const label = trimmed.slice(1).trim();
    return label ? { kind: 'section', label } : { kind: 'blank' };
  }

  const bracket = BRACKET_LINE.exec(trimmed);
  if (bracket) {
    const label = bracket[1].trim();
    if (label && !isChordSymbol(label)) return { kind: 'section', label };
  }

  const directive = matchDirective(trimmed, metadata);
  if (directive !== undefined) return directive;

  const words: WordToken[] = [];
  const pattern = /\[([^\]]*)\]|([^\s[\]]+)|(\s+)/g;
  let pending: { chord: string; start: number; gapBefore: boolean } | null = null;
  let gap = false;
  let emitted = false;
  let match: RegExpExecArray | null;

  const emit = (token: WordToken) => {
    words.push(token);
    emitted = true;
    gap = false;
    pending = null;
  };

  while ((match = pattern.exec(row))) {
    const start = offset + match.index;
    if (match[1] !== undefined) {
      const hadGap = gap;
      if (pending) {
        emit({
          text: '',
          chord: pending.chord,
          start: pending.start,
          end: pending.start,
          gapBefore: pending.gapBefore,
          chordIndex: null,
        });
      }
      const chord = match[1].trim();
      if (chord) pending = { chord, start, gapBefore: emitted && hadGap };
      gap = false;
      continue;
    }
    if (match[3] !== undefined) {
      gap = true;
      continue;
    }
    const text = match[2];
    if (!text) continue;
    emit({
      text,
      chord: pending?.chord ?? null,
      start,
      end: start + text.length,
      gapBefore: pending ? pending.gapBefore : emitted && gap,
      chordIndex: null,
    });
  }

  if (pending) {
    emit({
      text: '',
      chord: pending.chord,
      start: pending.start,
      end: pending.start,
      gapBefore: pending.gapBefore,
      chordIndex: null,
    });
  }

  return { kind: 'lyrics', words };
}

function matchDirective(
  trimmed: string,
  metadata: Pick<ChordProChart, 'title' | 'artist' | 'key' | 'capo'>,
): DisplayLine | null | undefined {
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  const match = DIRECTIVE.exec(trimmed);
  if (!match) return undefined;

  const name = match[1].toLowerCase();
  const value = match[2]?.trim() ?? '';
  if (name === 'title' || name === 't') {
    if (value) metadata.title = value;
    return null;
  }
  if (name === 'artist' || name === 'a') {
    if (value) metadata.artist = value;
    return null;
  }
  if (name === 'key' || name === 'k') {
    if (value) metadata.key = value;
    return null;
  }
  if (name === 'capo') {
    if (value) metadata.capo = value;
    return null;
  }
  if (END_NAMES.has(name)) return null;
  if (COMMENT_NAMES.has(name)) return { kind: 'section', label: value || 'Note' };

  const preset = SECTION_LABELS[name];
  if (preset) return { kind: 'section', label: value || preset };
  return null;
}
