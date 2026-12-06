import { isChordSymbol } from './chords';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

const PITCH_CLASS: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const MAJOR_ACCIDENTALS: Record<string, number> = {
  C: 0,
  'C#': 7,
  Db: 5,
  D: 2,
  'D#': 9,
  Eb: 3,
  E: 4,
  F: 1,
  'F#': 6,
  Gb: 6,
  G: 1,
  'G#': 8,
  Ab: 4,
  A: 3,
  'A#': 10,
  Bb: 2,
  B: 5,
  Cb: 7,
};

const SUFFIX_INTERVALS: Record<string, readonly number[]> = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  ma7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  sus: [0, 5, 7],
  dim: [0, 3, 6],
  o: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  o7: [0, 3, 6, 9],
  aug: [0, 4, 8],
  '+': [0, 4, 8],
  add9: [0, 4, 7, 2],
  madd9: [0, 3, 7, 2],
  '5': [0, 7],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  '9': [0, 4, 7, 10, 2],
  maj9: [0, 4, 7, 11, 2],
  m9: [0, 3, 7, 10, 2],
  m7b5: [0, 3, 6, 10],
  '7sus4': [0, 5, 7, 10],
  '7sus2': [0, 2, 7, 10],
  aug7: [0, 4, 8, 10],
  '7#5': [0, 4, 8, 10],
  'maj7#5': [0, 4, 8, 11],
};

const CHORD_TONE = 0.5;
const ANCHOR = 1;

interface ParsedKey {
  root: string;
  pitch: number;
  minor: boolean;
}

interface ParsedSymbol {
  root: string;
  suffix: string;
  bass?: string;
}

export function clampSemitones(semitones: number): number {
  if (!Number.isFinite(semitones)) return 0;
  return Math.max(-6, Math.min(6, Math.trunc(semitones)));
}

export function prefersFlats(key: string): boolean {
  const parsed = parseKey(key);
  if (!parsed) return false;
  if (parsed.root.includes('b')) return true;
  if (parsed.root.includes('#')) return false;
  if (!parsed.minor) return parsed.root === 'F';
  return parsed.root === 'D' || parsed.root === 'G' || parsed.root === 'C';
}

export function transposeKey(key: string, semitones: number): string {
  return shiftKey(key, clampSemitones(semitones));
}

/** Transpose without the ±6 stage limit, so a capo on frets 7–11 still spells a key. */
export function shiftKey(key: string, semitones: number): string {
  const steps = Number.isFinite(semitones) ? Math.trunc(semitones) : 0;
  const parsed = parseKey(key);
  if (!parsed || steps === 0) return key.trim();
  const pitch = mod12(parsed.pitch + steps);
  const useFlats = preferFlatsForTarget(parsed, pitch, steps);
  const name = (useFlats ? FLAT_NAMES : SHARP_NAMES)[pitch];
  return parsed.minor ? `${name}m` : name;
}

export function transposeChordSymbol(symbol: string, semitones: number, spellingKey: string): string {
  return shiftChordSymbol(symbol, clampSemitones(semitones), spellingKey);
}

/** Move a chord symbol by any number of semitones. Used for capo, which can exceed ±6. */
export function shiftChordSymbol(symbol: string, semitones: number, spellingKey: string): string {
  const steps = Number.isFinite(semitones) ? Math.trunc(semitones) : 0;
  const parsed = parseChordSymbol(symbol);
  if (!parsed || steps === 0) return symbol.trim();
  const useFlats = prefersFlats(spellingKey);
  const rootPitch = PITCH_CLASS[parsed.root];
  if (rootPitch == null) return symbol.trim();
  const root = (useFlats ? FLAT_NAMES : SHARP_NAMES)[mod12(rootPitch + steps)];
  if (!parsed.bass) return `${root}${parsed.suffix}`;
  const bassPitch = PITCH_CLASS[parsed.bass];
  if (bassPitch == null) return `${root}${parsed.suffix}`;
  const bass = (useFlats ? FLAT_NAMES : SHARP_NAMES)[mod12(bassPitch + steps)];
  return `${root}${parsed.suffix}/${bass}`;
}

export function transposeChordPro(
  source: string,
  semitones: number,
  currentKey = 'C',
): { body: string; key: string } {
  return shiftChordPro(source, clampSemitones(semitones), currentKey);
}

/** Shift a chart by any number of frets. Capo changes can land outside the ±6 transpose buttons. */
export function shiftChordPro(
  source: string,
  semitones: number,
  currentKey = 'C',
): { body: string; key: string } {
  const steps = Number.isFinite(semitones) ? Math.trunc(semitones) : 0;
  const fromKey = currentKey.trim() || 'C';
  if (steps === 0) return { body: source, key: fromKey };
  const key = shiftKey(fromKey, steps);
  const body = source
    .replace(/\[([^\]]+)\]/g, (full, inner: string) => {
      const label = inner.trim();
      if (!isChordSymbol(label)) return full;
      return `[${shiftChordSymbol(label, steps, key)}]`;
    })
    .replace(/\{(key|k)(\s*:\s*)([^}]*)\}/gi, (_full, name: string, separator: string, value: string) => {
      const written = value.trim() || fromKey;
      return `{${name}${separator}${shiftKey(written, steps)}}`;
    });
  return { body, key };
}

const HARMONIC_DECAY = 0.6;
const HARMONIC_COUNT = 6;

export interface ChordProfile {
  /** Peak-normalized pitch classes. The attack chroma is scored against this. */
  pitch: number[];
  /** Chord tones plus harmonics 2–6, L2-normalized. The sustain chroma is scored against this. */
  harmonic: number[];
  bassPc: number | null;
  root: number | null;
  /** Pitch class of the fifth, including diminished and augmented fifths. */
  fifth: number | null;
}

export function chordProfile(symbol: string): ChordProfile {
  const pitch = chordToPitchClasses(symbol);
  const empty = emptyProfile(pitch);
  if (!isChordSymbol(symbol)) return empty;
  const parsed = parseChordSymbol(symbol);
  if (!parsed) return empty;
  const root = PITCH_CLASS[parsed.root];
  if (root == null) return empty;
  const intervals = intervalsFor(parsed.suffix);
  const tones = new Set<number>();
  for (const interval of intervals) tones.add(mod12(root + interval));
  const bassPc = parsed.bass ? (PITCH_CLASS[parsed.bass] ?? root) : root;
  if (bassPc != null) tones.add(bassPc);
  const harmonic = emptyChroma();
  for (const pc of tones) {
    for (let partial = 1; partial <= HARMONIC_COUNT; partial += 1) {
      const folded = mod12(pc + Math.round(12 * Math.log2(partial)));
      harmonic[folded] += HARMONIC_DECAY ** (partial - 1);
    }
  }
  return {
    pitch,
    harmonic: unitEnergy(harmonic),
    bassPc,
    root,
    fifth: fifthPitch(root, intervals),
  };
}

function emptyProfile(pitch: number[]): ChordProfile {
  return { pitch, harmonic: emptyChroma(), bassPc: null, root: null, fifth: null };
}

function fifthPitch(root: number, intervals: number[]): number | null {
  if (intervals.includes(7)) return mod12(root + 7);
  if (intervals.includes(6)) return mod12(root + 6);
  if (intervals.includes(8)) return mod12(root + 8);
  return null;
}

function unitEnergy(values: number[]): number[] {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum);
  if (norm === 0) return values;
  return values.map((value) => value / norm);
}

export function chordToPitchClasses(chordSymbol: string): number[] {
  const chroma = emptyChroma();
  if (!isChordSymbol(chordSymbol)) return chroma;
  const parsed = parseChordSymbol(chordSymbol);
  if (!parsed) return chroma;
  const root = PITCH_CLASS[parsed.root];
  if (root == null) return chroma;

  for (const interval of intervalsFor(parsed.suffix)) {
    const pitch = mod12(root + interval);
    chroma[pitch] = Math.max(chroma[pitch], CHORD_TONE);
  }
  chroma[root] = Math.max(chroma[root], ANCHOR);
  if (parsed.bass) {
    const bass = PITCH_CLASS[parsed.bass];
    if (bass != null) chroma[bass] = Math.max(chroma[bass], ANCHOR);
  }

  const peak = Math.max(...chroma);
  if (peak === 0) return chroma;
  return chroma.map((weight) => weight / peak);
}

function parseChordSymbol(symbol: string): ParsedSymbol | null {
  const match = /^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/.exec(symbol.trim());
  if (!match) return null;
  if (PITCH_CLASS[match[1]] == null) return null;
  if (match[3] && PITCH_CLASS[match[3]] == null) return null;
  return {
    root: match[1],
    suffix: match[2] ?? '',
    ...(match[3] ? { bass: match[3] } : {}),
  };
}

function parseKey(key: string): ParsedKey | null {
  const match = /^([A-G](?:#|b)?)(.*)$/.exec(key.trim());
  if (!match) return null;
  const pitch = PITCH_CLASS[match[1]];
  if (pitch == null) return null;
  const rest = match[2].trim().toLowerCase();
  const minor = rest === 'm' || rest === 'min' || rest === 'minor' || (rest.startsWith('m') && !rest.startsWith('maj'));
  return { root: match[1], pitch, minor };
}

function preferFlatsForTarget(source: ParsedKey, targetPitch: number, steps: number): boolean {
  const sharpName = SHARP_NAMES[targetPitch];
  const flatName = FLAT_NAMES[targetPitch];
  const sharpAcc = signatureAccidentals(sharpName, source.minor);
  const flatAcc = signatureAccidentals(flatName, source.minor);
  if (flatAcc < sharpAcc) return true;
  if (sharpAcc < flatAcc) return false;
  if (source.root.includes('b')) return true;
  if (source.root.includes('#')) return false;
  if (!source.minor && source.root === 'F') return true;
  if (source.minor && (source.root === 'D' || source.root === 'G' || source.root === 'C')) return true;
  if (!source.minor && ['G', 'D', 'A', 'E', 'B'].includes(source.root)) return false;
  if (source.minor && (source.root === 'E' || source.root === 'B')) return false;
  return steps < 0;
}

function signatureAccidentals(tonicName: string, minor: boolean): number {
  const pitch = PITCH_CLASS[tonicName];
  if (pitch == null) return 99;
  if (!minor) return MAJOR_ACCIDENTALS[tonicName] ?? 99;
  const relative = mod12(pitch + 3);
  if (tonicName.includes('b')) return MAJOR_ACCIDENTALS[FLAT_NAMES[relative]] ?? 99;
  if (tonicName.includes('#')) return MAJOR_ACCIDENTALS[SHARP_NAMES[relative]] ?? 99;
  const sharpAcc = MAJOR_ACCIDENTALS[SHARP_NAMES[relative]] ?? 99;
  const flatAcc = MAJOR_ACCIDENTALS[FLAT_NAMES[relative]] ?? 99;
  return Math.min(sharpAcc, flatAcc);
}

function intervalsFor(suffix: string): number[] {
  const key = canonicalSuffix(suffix);
  const known = SUFFIX_INTERVALS[key];
  if (known) return [...known];

  const tones = new Set<number>([0, 4, 7]);
  const minor = key.startsWith('m') && !key.startsWith('maj');
  if (minor) {
    tones.delete(4);
    tones.add(3);
  }
  if (key.includes('sus4')) {
    tones.delete(4);
    tones.delete(3);
    tones.add(5);
  } else if (key.includes('sus2')) {
    tones.delete(4);
    tones.delete(3);
    tones.add(2);
  }
  if (key.includes('dim') || key.includes('°')) {
    tones.clear();
    tones.add(0);
    tones.add(3);
    tones.add(6);
  }
  if (key.includes('aug') || key.includes('+')) {
    tones.delete(7);
    tones.add(8);
  }
  if (key.includes('b5')) {
    tones.delete(7);
    tones.add(6);
  }
  if (key.includes('maj7') || key.includes('ma7')) tones.add(11);
  else if (key.includes('7')) tones.add(10);
  if (key.includes('9') || key.includes('add2')) tones.add(2);
  if (key.includes('6')) tones.add(9);
  return [...tones];
}

function canonicalSuffix(suffix: string): string {
  return suffix
    .trim()
    .replace(/[Δδ]/g, 'maj')
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/major/g, 'maj')
    .replace(/minor/g, 'm')
    .replace(/min/g, 'm')
    .replace(/\s+/g, '');
}

function emptyChroma(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function mod12(value: number): number {
  return ((value % 12) + 12) % 12;
}
