export const KEYS = [
  'C',
  'G',
  'D',
  'A',
  'E',
  'F',
  'Bb',
  'Eb',
  'Am',
  'Em',
  'Dm',
  'Bm',
  'F#m',
  'Gm',
] as const;

export const CHORD_GROUPS: { label: string; chords: string[] }[] = [
  {
    label: 'Major',
    chords: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  },
  {
    label: 'Minor',
    chords: ['Am', 'A#m', 'Bm', 'Cm', 'C#m', 'Dm', 'Em', 'Fm', 'F#m', 'Gm'],
  },
  {
    label: 'Sevens',
    chords: ['G7', 'C7', 'D7', 'A7', 'E7', 'B7', 'F7'],
  },
  {
    label: 'Color',
    chords: ['Cmaj7', 'Am7', 'Dm7', 'Em7', 'Fmaj7', 'Gmaj7', 'Dsus4', 'Asus4', 'Cadd9'],
  },
];

const CHORD_PATTERN =
  /^[A-G](?:#|b)?(?:(?:major|maj|minor|min|dim|aug|sus|add|ma|m|\+|°|ø|o|Δ|#\d+|b\d+|\d+|\([^)]*\))+)?(?:\/[A-G](?:#|b)?)?$/;

export function normalizeChord(input: string): string {
  return input.trim().replace(/[[\]]/g, '');
}

export function isChordSymbol(input: string): boolean {
  const chord = normalizeChord(input);
  return chord.length > 0 && chord.length <= 24 && CHORD_PATTERN.test(chord);
}
