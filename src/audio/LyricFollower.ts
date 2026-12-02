import { doubleMetaphone } from 'double-metaphone';
import type { DisplayLine } from '../lib/chordpro';
import { AudioEngine, SPEECH_RATE } from './AudioEngine';
import { VoskLyricWorker } from './VoskLyricWorker';

export interface LyricAnchor {
  chordIndex: number;
  words: string[];
}

export interface LyricHit {
  chordIndex: number;
  word: string;
  at: number;
  phrase: boolean;
  /** How many phonetic words locked this hit. Three confirms a leap. */
  words?: number;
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
  detail: string | null;
}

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
  const [leftPrimary, leftSecondary] = doubleMetaphone(spoken);
  const [rightPrimary, rightSecondary] = doubleMetaphone(lyric);
  if (!leftPrimary || !rightPrimary) return false;
  if (
    leftPrimary === rightPrimary
    || leftPrimary === rightSecondary
    || leftSecondary === rightPrimary
    || leftSecondary === rightSecondary
  ) {
    return true;
  }
  return leftPrimary.length >= 4 && rightPrimary.length >= 4 && leftPrimary[0] === rightPrimary[0] && levenshtein(leftPrimary, rightPrimary) <= 1;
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
      return { chordIndex: anchor.chordIndex, word: phrase[2] ?? anchor.text, at: now, phrase: true, words: 3 };
    }
  }
  return null;
}

export function lyricEngineAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof Worker !== 'undefined';
}

export function speechRecognitionAvailable(): boolean {
  return lyricEngineAvailable();
}

/** Lyric phrases in the lines just behind and a few ahead, plus the unknown token. */
export function lyricGrammar(words: LyricWord[], chordIndex: number): string[] {
  const line = lineOf(words, chordIndex);
  const grouped = new Map<number, string[]>();
  for (const word of words) {
    if (isHum(word.text)) continue;
    if (word.line < line - 1 || word.line > line + 4) continue;
    const tokens = grouped.get(word.line) ?? [];
    const text = cleanPhrase(word.text);
    if (text) tokens.push(text);
    grouped.set(word.line, tokens);
  }
  const phrases = new Set<string>(['[unk]']);
  for (const tokens of grouped.values()) {
    if (tokens.length === 0) continue;
    phrases.add(tokens.join(' '));
    for (let start = 0; start <= tokens.length - 3; start += 1) phrases.add(tokens.slice(start, start + 3).join(' '));
  }
  return [...phrases];
}

/** Map recognized text onto lyric words with Double Metaphone. A 3-word run may leave the local window. */
export function alignLyrics(words: LyricWord[], index: number, tokens: string[], now: number): LyricHit | null {
  const spoken = tokens
    .map((token) => normalizeToken(token))
    .filter((token) => token.length >= 2 && token !== 'unk' && !isHum(token));
  if (spoken.length === 0) return null;
  if (spoken.length >= 3) {
    const triple = matchRun(words, spoken.slice(-3), index);
    if (triple) return { chordIndex: triple.chordIndex, word: triple.word, at: now, phrase: true, words: 3 };
  }
  const line = lineOf(words, index);
  const pool = words.filter((word) => word.line >= line - 1 && word.line <= line + 4 && !isHum(word.text));
  if (spoken.length >= 2) {
    const pair = matchRun(pool, spoken.slice(-2), index);
    if (pair) {
      return { chordIndex: pair.chordIndex, word: pair.word, at: now, phrase: pair.chordIndex > index + 1, words: 2 };
    }
  }
  const last = spoken.at(-1);
  if (!last || wordWeight(last) < 0.4) return null;
  let best: { chordIndex: number; word: string; distance: number } | null = null;
  for (const word of pool) {
    if (wordWeight(word.text) < 0.4 || !phoneticMatch(last, word.text)) continue;
    const distance = Math.abs(word.chordIndex - index);
    if (!best || distance < best.distance || (distance === best.distance && word.chordIndex >= index && best.chordIndex < index)) {
      best = { chordIndex: word.chordIndex, word: word.text, distance };
    }
  }
  if (!best) return null;
  return { chordIndex: best.chordIndex, word: best.word, at: now, phrase: best.chordIndex > index + 1, words: 1 };
}

export class LyricFollower {
  onMatch: ((hit: LyricHit) => void) | null = null;
  onWord: ((word: string) => void) | null = null;
  onTranscript: ((transcript: string) => void) | null = null;
  onStatus: ((status: LyricStatus) => void) | null = null;

  private vosk: VoskLyricWorker | null = null;
  private words: LyricWord[] = [];
  private index = 0;
  private want = false;
  private supported = lyricEngineAvailable();
  private error: string | null = null;
  private detail: string | null = null;
  private grammarKey = '';
  private pcmStop: (() => void) | null = null;
  private speechRing = new Float32Array(SPEECH_RATE);
  private speechWrite = 0;
  private speechFilled = 0;
  private speechRate = SPEECH_RATE;
  private level = 0;

  setLyrics(words: LyricWord[]): void {
    this.words = words;
    this.pushGrammar();
  }

  setIndex(index: number): void {
    this.index = index;
    this.pushGrammar();
  }

  /** Read the 16 kHz hop from the same raw capture the chord engine uses. */
  attach(engine: AudioEngine): void {
    this.detachAudio();
    this.pcmStop = engine.subscribe((frame) => {
      this.writeSpeech(frame.speech, frame.speechRate);
      if (this.want) this.vosk?.accept(frame.speech, frame.speechRate);
    });
  }

  detachAudio(): void {
    this.pcmStop?.();
    this.pcmStop = null;
  }

  get speechLevel(): number {
    return this.level;
  }

  /** Latest shared speech audio, oldest sample first. Empty until the engine is running. */
  recentSpeech(): { samples: Float32Array; sampleRate: number } {
    const count = this.speechFilled;
    const output = new Float32Array(count);
    const ring = this.speechRing;
    const start = (this.speechWrite - count + ring.length) % ring.length;
    for (let index = 0; index < count; index += 1) output[index] = ring[(start + index) % ring.length] ?? 0;
    return { samples: output, sampleRate: this.speechRate };
  }

  start(): void {
    if (!this.supported) {
      this.error = 'Offline lyric recognition needs a secure page and Web Workers.';
      this.detail = null;
      this.emit();
      return;
    }
    this.error = null;
    this.want = true;
    this.ensureVosk();
    this.detail = this.vosk?.isReady ? null : 'Loading the offline lyric model…';
    this.pushGrammar();
    this.emit();
  }

  stop(): void {
    this.want = false;
    this.detail = null;
    this.vosk?.stop();
    this.emit();
  }

  dispose(): void {
    this.detachAudio();
    this.want = false;
    this.vosk?.dispose();
    this.vosk = null;
    this.emit();
  }

  private writeSpeech(samples: Float32Array, sampleRate: number): void {
    if (!(sampleRate > 0) || samples.length === 0) return;
    this.speechRate = sampleRate;
    const ring = this.speechRing;
    let write = this.speechWrite;
    let sum = 0;
    const start = samples.length > ring.length ? samples.length - ring.length : 0;
    for (let index = start; index < samples.length; index += 1) {
      const sample = samples[index] ?? 0;
      ring[write] = sample;
      write += 1;
      if (write === ring.length) write = 0;
      sum += sample * sample;
    }
    const written = samples.length - start;
    this.speechWrite = write;
    this.speechFilled = Math.min(ring.length, this.speechFilled + written);
    this.level = this.level * 0.8 + Math.sqrt(sum / written) * 0.2;
  }

  private ensureVosk(): void {
    if (this.vosk) return;
    const vosk = new VoskLyricWorker();
    vosk.onReady = () => {
      this.detail = null;
      this.error = null;
      this.pushGrammar();
      this.emit();
    };
    vosk.onError = (message) => {
      this.error = message;
      this.detail = null;
      this.emit();
    };
    vosk.onPartial = (text) => this.consume(text);
    vosk.onFinal = (text) => this.consume(text);
    vosk.start();
    this.vosk = vosk;
  }

  private pushGrammar(): void {
    const phrases = lyricGrammar(this.words, this.index);
    const key = phrases.join('\n');
    if (key === this.grammarKey) return;
    this.grammarKey = key;
    this.vosk?.setGrammar(phrases);
  }

  private consume(text: string): void {
    const transcript = text.replace(/\s+/g, ' ').trim();
    if (!transcript || transcript === '[unk]') return;
    this.error = null;
    this.onTranscript?.(transcript);
    const tokens = transcript.split(/\s+/).filter((token) => token !== '[unk]').slice(-8);
    const last = tokens.map(normalizeToken).filter(Boolean).at(-1);
    if (last) this.onWord?.(last);
    const hit = alignLyrics(this.words, this.index, tokens, Date.now());
    if (hit) this.onMatch?.(hit);
    this.emit();
  }

  private emit(): void {
    this.onStatus?.({
      supported: this.supported,
      listening: this.want && this.supported && Boolean(this.vosk?.isReady),
      error: this.error,
      detail: this.detail,
    });
  }
}

function lineOf(words: LyricWord[], chordIndex: number): number {
  let line = 0;
  for (const word of words) {
    if (word.chordIndex <= chordIndex) line = word.line;
  }
  return line;
}

function matchRun(words: LyricWord[], phrase: string[], near: number): { chordIndex: number; word: string } | null {
  let best: { chordIndex: number; word: string; distance: number } | null = null;
  for (let start = 0; start <= words.length - phrase.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < phrase.length; offset += 1) {
      const lyric = words[start + offset];
      if (!lyric || isHum(lyric.text) || !phoneticMatch(phrase[offset] ?? '', lyric.text)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    const anchor = words[start + phrase.length - 1];
    if (!anchor) continue;
    const distance = Math.abs(anchor.chordIndex - near);
    const ahead = anchor.chordIndex >= near;
    const bestAhead = (best?.chordIndex ?? -1) >= near;
    if (!best || distance < best.distance || (distance === best.distance && ahead && !bestAhead)) {
      best = { chordIndex: anchor.chordIndex, word: anchor.text, distance };
    }
  }
  if (!best) return null;
  return { chordIndex: best.chordIndex, word: best.word };
}

function cleanPhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isHum(token: string): boolean {
  return /^(m+|hm+|mmhm+|la+|na+|ah+|oh+|oo+|ha+)$/.test(token);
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
