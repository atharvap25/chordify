import type { DisplayLine } from '../lib/chordpro';

export interface LyricAnchor {
  chordIndex: number;
  words: string[];
}

export interface LyricHit {
  chordIndex: number;
  word: string;
  at: number;
  phrase: boolean;
}

export interface LyricStatus {
  supported: boolean;
  listening: boolean;
}

type SpeechResultEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

interface BrowserSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechCtor = new () => BrowserSpeechRecognition;

export function lyricAnchors(lines: DisplayLine[]): LyricAnchor[] {
  const groups = new Map<number, string[]>();
  let chordIndex = -1;
  for (const line of lines) {
    if (line.kind !== 'lyrics') continue;
    for (const word of line.words) {
      if (word.chordIndex != null) chordIndex = word.chordIndex;
      const text = normalizeToken(word.text);
      if (chordIndex < 0 || !text) continue;
      const words = groups.get(chordIndex) ?? [];
      words.push(text);
      groups.set(chordIndex, words);
    }
  }
  return [...groups.entries()].map(([index, words]) => ({ chordIndex: index, words }));
}

export function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9']+/g, '');
}

export function wordsMatch(spoken: string, lyric: string): boolean {
  if (!spoken || !lyric) return false;
  if (spoken === lyric) return true;
  if (spoken.length < 4 || lyric.length < 4) return false;
  return levenshtein(spoken, lyric) <= 1;
}

export function matchLyric(anchors: LyricAnchor[], index: number, tokens: string[], now: number): LyricHit | null {
  const spoken = tokens.map(normalizeToken).filter(Boolean);
  if (spoken.length === 0) return null;
  const phrase = matchPhrase(anchors, index, spoken, now);
  if (phrase) return phrase;
  const last = spoken[spoken.length - 1] ?? '';
  const window = anchors.filter((anchor) => anchor.chordIndex === index + 1 || anchor.chordIndex === index + 2);
  for (const anchor of window) {
    if (anchor.words.some((word) => wordsMatch(last, word))) {
      return { chordIndex: anchor.chordIndex, word: last, at: now, phrase: false };
    }
  }
  return null;
}

export function speechRecognitionAvailable(): boolean {
  return speechCtor() != null;
}

export class LyricFollower {
  onMatch: ((hit: LyricHit) => void) | null = null;
  onWord: ((word: string) => void) | null = null;
  onStatus: ((status: LyricStatus) => void) | null = null;

  private recognition: BrowserSpeechRecognition | null = null;
  private anchors: LyricAnchor[] = [];
  private index = 0;
  private want = false;
  private supported = speechRecognitionAvailable();

  constructor() {
    const Ctor = speechCtor();
    if (!Ctor || typeof window === 'undefined') return;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = (event) => this.onResult(event);
    recognition.onend = () => {
      if (!this.want) return;
      this.startEngine();
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'network') {
        this.supported = false;
        this.want = false;
        this.emit();
      }
    };
    this.recognition = recognition;
  }

  setLyrics(anchors: LyricAnchor[]): void {
    this.anchors = anchors;
  }

  setIndex(index: number): void {
    this.index = index;
  }

  start(): void {
    if (!this.recognition || !this.supported) {
      this.supported = false;
      this.emit();
      return;
    }
    this.want = true;
    this.startEngine();
    this.emit();
  }

  stop(): void {
    this.want = false;
    try {
      this.recognition?.stop();
    } catch {
      // Stopping a recognition that never started throws in some browsers.
    }
    this.emit();
  }

  dispose(): void {
    this.stop();
    if (!this.recognition) return;
    this.recognition.onresult = null;
    this.recognition.onend = null;
    this.recognition.onerror = null;
    this.recognition = null;
  }

  private startEngine(): void {
    try {
      this.recognition?.start();
    } catch {
      // Chrome throws if start() is called while a session is already running.
    }
  }

  private onResult(event: SpeechResultEvent): void {
    const chunks: string[] = [];
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const transcript = event.results[index]?.[0]?.transcript ?? '';
      if (transcript) chunks.push(transcript);
    }
    const tokens = chunks.join(' ').split(/\s+/);
    const last = tokens.map(normalizeToken).filter(Boolean).at(-1);
    if (last) this.onWord?.(last);
    const hit = matchLyric(this.anchors, this.index, tokens, Date.now());
    if (hit) this.onMatch?.(hit);
  }

  private emit(): void {
    this.onStatus?.({ supported: this.supported, listening: this.want && this.supported });
  }
}

function matchPhrase(anchors: LyricAnchor[], index: number, spoken: string[], now: number): LyricHit | null {
  const sequence = anchors
    .filter((anchor) => anchor.chordIndex === index + 2 || anchor.chordIndex === index + 3)
    .flatMap((anchor) => anchor.words.map((word) => ({ chordIndex: anchor.chordIndex, word })));
  if (sequence.length < 2 || spoken.length < 2) return null;
  const recent = spoken.slice(-4);
  for (let spokenIndex = 0; spokenIndex < recent.length - 1; spokenIndex += 1) {
    for (let lyricIndex = 0; lyricIndex < sequence.length - 1; lyricIndex += 1) {
      const first = recent[spokenIndex] ?? '';
      const second = recent[spokenIndex + 1] ?? '';
      const left = sequence[lyricIndex];
      const right = sequence[lyricIndex + 1];
      if (!left || !right) continue;
      if (wordsMatch(first, left.word) && wordsMatch(second, right.word)) {
        return { chordIndex: right.chordIndex, word: second, at: now, phrase: true };
      }
    }
  }
  return null;
}

function levenshtein(left: string, right: string): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const grid = Array.from({ length: rows }, () => Array<number>(cols).fill(0));
  for (let row = 0; row < rows; row += 1) grid[row][0] = row;
  for (let col = 0; col < cols; col += 1) grid[0][col] = col;
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      grid[row][col] = Math.min(grid[row - 1][col] + 1, grid[row][col - 1] + 1, grid[row - 1][col - 1] + cost);
    }
  }
  return grid[left.length][right.length] ?? Math.max(left.length, right.length);
}

function speechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const host = window as Window & { webkitSpeechRecognition?: SpeechCtor; SpeechRecognition?: SpeechCtor };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}
