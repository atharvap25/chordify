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

export interface LyricWord {
  chordIndex: number;
  text: string;
  line: number;
}

export interface LyricStatus {
  supported: boolean;
  listening: boolean;
  error: string | null;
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

export function lyricWords(lines: DisplayLine[]): LyricWord[] {
  const words: LyricWord[] = [];
  let chordIndex = -1;
  let line = 0;
  for (const row of lines) {
    if (row.kind !== 'lyrics') continue;
    let used = false;
    for (const word of row.words) {
      if (word.chordIndex != null) chordIndex = word.chordIndex;
      const text = normalizeToken(word.text);
      if (chordIndex < 0 || !text) continue;
      words.push({ chordIndex, text, line });
      used = true;
    }
    if (used) line += 1;
  }
  return words;
}

export function lyricLineStarts(words: LyricWord[]): number[] {
  const starts: number[] = [];
  let previous = -1;
  for (const word of words) {
    if (word.line === previous || isHum(word.text)) continue;
    const sung = words.some((item) => item.line === word.line && !isHum(item.text) && wordWeight(item.text) >= 0.4);
    if (!sung) continue;
    starts.push(word.chordIndex);
    previous = word.line;
  }
  return starts;
}

export function lyricAnchors(lines: DisplayLine[]): LyricAnchor[] {
  const groups = new Map<number, string[]>();
  for (const word of lyricWords(lines)) {
    const list = groups.get(word.chordIndex) ?? [];
    list.push(word.text);
    groups.set(word.chordIndex, list);
  }
  return [...groups.entries()].map(([chordIndex, words]) => ({ chordIndex, words }));
}

export function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9']+/g, '');
}

/** Consonant skeleton. Sung vowels stretch and get misheard; the consonants usually survive. */
export function singKey(word: string): string {
  let text = normalizeToken(word).replace(/[^a-z]/g, '');
  text = text.replace(/(.)\1+/g, '$1');
  if (!text) return '';
  text = text.replace(/th/g, 't').replace(/ph/g, 'f').replace(/sh|ch/g, 'x').replace(/ck/g, 'k');
  const first = text[0] ?? '';
  const rest = text.slice(1).replace(/[aeiouyhw]/g, '');
  return (first + rest).replace(/(.)\1+/g, '$1');
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'i', 'you', 'me', 'my', 'we', 'to', 'of', 'in', 'on', 'it', 'is', 'was', 'be', 'im', 'its']);

/** Compact metaphone: digraphs, dropped vowels, and a leading H that singing often loses. */
export function metaphone(word: string): string {
  let text = normalizeToken(word).replace(/[^a-z]/g, '');
  if (!text) return '';
  text = text.replace(/(.)\1+/g, '$1');
  if (/^(kn|gn|pn|wr)/.test(text)) text = text.slice(1);
  text = text.replace(/th/g, '0').replace(/sh|ch/g, 'x').replace(/ph/g, 'f').replace(/ck/g, 'k');
  text = text.replace(/h/g, '');
  if (!text) return '';
  const first = /[aeiouy]/.test(text[0] ?? '') ? 'a' : (text[0] ?? '');
  const rest = text.slice(1).replace(/[aeiouy]/g, '');
  return (first + rest).replace(/(.)\1+/g, '$1');
}

export function wordWeight(word: string): number {
  if (STOP_WORDS.has(word) || word.length <= 2) return 0.15;
  const syllables = word.replace(/[^aeiouy]+/g, ' ').trim().split(' ').filter(Boolean).length;
  if (syllables >= 3 || word.length >= 7) return 1;
  if (syllables >= 2 || word.length >= 5) return 0.75;
  return 0.45;
}

export function phoneticMatch(spoken: string, lyric: string): boolean {
  if (sungMatch(spoken, lyric)) return true;
  const left = metaphone(spoken);
  const right = metaphone(lyric);
  if (left.length < 2 || right.length < 2) return false;
  if (left === right) return true;
  return left[0] === right[0] && levenshtein(left, right) <= 1;
}

export function sungMatch(spoken: string, lyric: string): boolean {
  if (wordsMatch(spoken, lyric)) return true;
  const left = singKey(spoken);
  const right = singKey(lyric);
  if (left.length < 3 || right.length < 3) return false;
  if (left === right) return true;
  const gap = Math.abs(left.length - right.length);
  if (gap <= 2 && (left.startsWith(right) || right.startsWith(left) || left.endsWith(right) || right.endsWith(left))) {
    return true;
  }
  return left[0] === right[0] && levenshtein(left, right) <= 1;
}

export function wordsMatch(spoken: string, lyric: string): boolean {
  if (!spoken || !lyric) return false;
  if (spoken === lyric) return true;
  if (spoken.length < 4 || lyric.length < 4) return false;
  if (levenshtein(spoken, lyric) <= 1) return true;
  const gap = Math.abs(spoken.length - lyric.length);
  if (gap === 0 || gap > 2) return false;
  return spoken.endsWith(lyric) || spoken.startsWith(lyric) || lyric.endsWith(spoken) || lyric.startsWith(spoken);
}

export function matchLyric(words: LyricWord[], index: number, tokens: string[], now: number): LyricHit | null {
  const spoken = tokens.map(normalizeToken).filter((token) => token.length >= 3 && !isHum(token));
  const last = spoken.at(-1);
  if (!last) return null;
  const previous = spoken.at(-2);
  const forms = previous && previous.length >= 2 ? [last, previous + last] : [last];
  let best: LyricHit | null = null;
  const consider = (chordIndex: number) => {
    if (chordIndex <= index || chordIndex > index + 4) return;
    if (best && chordIndex >= best.chordIndex) return;
    best = { chordIndex, word: last, at: now, phrase: chordIndex > index + 1 };
  };

  for (let cursor = 0; cursor < words.length; cursor += 1) {
    const word = words[cursor];
    const next = words[cursor + 1];
    if (!word || isHum(word.text)) continue;
    if (wordWeight(word.text) >= 0.4 && forms.some((form) => phoneticMatch(form, word.text))) consider(word.chordIndex);
    if (!next || isHum(next.text)) continue;
    const joined = word.text + next.text;
    if (!forms.some((form) => phoneticMatch(form, joined))) continue;
    const ahead = [word.chordIndex, next.chordIndex].filter((chord) => chord > index);
    if (ahead.length === 0) continue;
    const target = word.text.length < 4 && next.text.length >= 4 ? next.chordIndex : Math.min(...ahead);
    consider(target);
  }

  if (previous) {
    for (let cursor = 0; cursor < words.length - 1; cursor += 1) {
      const left = words[cursor];
      const right = words[cursor + 1];
      if (!left || !right || isHum(left.text) || isHum(right.text)) continue;
      if (wordWeight(left.text) < 0.4 && wordWeight(right.text) < 0.4) continue;
      if (!phoneticMatch(previous, left.text) || !phoneticMatch(last, right.text)) continue;
      const ahead = [left.chordIndex, right.chordIndex].filter((chord) => chord > index);
      if (ahead.length > 0) consider(Math.min(...ahead));
    }
  }
  return best;
}

export function findSectionJump(words: LyricWord[], index: number, tokens: string[], now: number): LyricHit | null {
  const spoken = tokens.map(normalizeToken).filter((token) => token.length >= 2 && !isHum(token));
  const phrase = spoken.slice(-3);
  const weight = phrase.reduce((sum, token) => sum + wordWeight(token), 0);
  if (phrase.length < 3 || weight < 1) return null;
  const groups = new Map<number, LyricWord[]>();
  for (const word of words) {
    const list = groups.get(word.line) ?? [];
    list.push(word);
    groups.set(word.line, list);
  }
  for (const group of groups.values()) {
    for (let start = 0; start <= group.length - 3; start += 1) {
      const slice = group.slice(start, start + 3);
      const matched = slice.every((word, offset) => phoneticMatch(phrase[offset] ?? '', word.text));
      const anchor = slice[0];
      if (!matched || !anchor) continue;
      if (anchor.chordIndex >= index - 1 && anchor.chordIndex <= index + 4) continue;
      return { chordIndex: anchor.chordIndex, word: phrase[2] ?? anchor.text, at: now, phrase: true };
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
  onTranscript: ((transcript: string) => void) | null = null;
  onStatus: ((status: LyricStatus) => void) | null = null;

  private recognition: BrowserSpeechRecognition | null = null;
  private words: LyricWord[] = [];
  private index = 0;
  private want = false;
  private supported = speechRecognitionAvailable();
  private error: string | null = null;
  private restartTimer = 0;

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
      window.clearTimeout(this.restartTimer);
      this.restartTimer = window.setTimeout(() => {
        if (this.want) this.startEngine();
      }, 300);
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      this.error = speechError(event.error);
      if (event.error === 'not-allowed' || event.error === 'audio-capture' || event.error === 'service-not-allowed') {
        this.want = false;
      }
      this.emit();
    };
    this.recognition = recognition;
  }

  setLyrics(words: LyricWord[]): void {
    this.words = words;
  }

  setIndex(index: number): void {
    this.index = index;
  }

  start(): void {
    if (!this.recognition || !this.supported) {
      this.supported = false;
      this.error = 'This browser has no speech recognition. Chrome on a computer is the reliable one.';
      this.emit();
      return;
    }
    this.error = null;
    this.want = true;
    this.startEngine();
    this.emit();
  }

  stop(): void {
    this.want = false;
    window.clearTimeout(this.restartTimer);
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
    for (let index = 0; index < event.results.length; index += 1) {
      const transcript = event.results[index]?.[0]?.transcript ?? '';
      if (transcript) chunks.push(transcript);
    }
    const transcript = chunks.join(' ').replace(/\s+/g, ' ').trim();
    const tokens = transcript.split(/\s+/).slice(-8);
    this.error = null;
    this.onTranscript?.(transcript);
    const last = tokens.map(normalizeToken).filter(Boolean).at(-1);
    if (last) this.onWord?.(last);
    const now = Date.now();
    const jump = findSectionJump(this.words, this.index, tokens, now);
    const hit = jump ?? matchLyric(this.words, this.index, tokens, now);
    if (hit) this.onMatch?.(hit);
    this.emit();
  }

  private emit(): void {
    this.onStatus?.({
      supported: this.supported,
      listening: this.want && this.supported,
      error: this.error,
    });
  }
}

function isHum(token: string): boolean {
  return /^(m+|hm+|mmhm+|la+|na+|ah+|oh+|oo+|ha+)$/.test(token);
}

function speechError(code: string): string {
  if (code === 'not-allowed') return 'Speech permission was blocked. Allow the microphone, then tap Listen again.';
  if (code === 'audio-capture') return 'The chord mic is holding the input. Switch to Lyrics so speech can use it.';
  if (code === 'network') return 'Speech recognition needs a network connection in this browser.';
  if (code === 'service-not-allowed') return 'Speech recognition is turned off in this browser.';
  return 'Speech recognition stopped. Tap Listen to try again.';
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
