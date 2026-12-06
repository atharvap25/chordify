import { chordProfile, type ChordProfile } from '../lib/musicTheory';
import { AudioEngine, type MicBlock, type PcmFrame } from './AudioEngine';
import { ChromaExtractor } from './ChromaExtractor';
import type { ReferenceTrace } from './referenceTrace';
import { ScoreFollower, type LyricAlignment } from './ScoreFollower';

export { canOpenMicrophone, currentMicBlock } from './AudioEngine';
export type { MicBlock } from './AudioEngine';

export const ANALYSIS_INTERVAL_MS = 60;
export const MIN_HOLD_MS = 950;
export const HOLD_COOLDOWN_MS = MIN_HOLD_MS;
export const ONSET_FLUX = 0.32;
export const ONSET_WINDOW_MS = 450;
export const SUSTAIN_MS = 350;
export const CHORD_ONLY_CONFIDENCE = 0.5;
export const SIMILAR_NEIGHBOR = 0.72;
export const SIMILAR_ONSET_FLUX = 0.18;
export const CHORD_ONLY_MS = 220;
export const LYRIC_CONFIDENCE = 0.45;
export const LYRIC_DECAY_MS = 1800;
export const CONFIDENCE_MARGIN = 0.08;
export const REPEAT_TEMPLATE_SIMILARITY = 0.98;
export const QUIET_RESET_MS = 220;
export const BANDPASS_LOW_HZ = 80;
export const BANDPASS_HIGH_HZ = 2500;
export const CHROMA_LOW_HZ = 82;
export const CHROMA_HIGH_HZ = 2500;
export const FUNDAMENTAL_HZ = 350;
export const HARMONIC_HZ = 1000;
export const FUNDAMENTAL_WEIGHT = 1.5;
export const PEAK_FLOOR = 0.08;
export const BASS_LOW_HZ = 75;
export const BASS_HIGH_HZ = 220;
export const TREBLE_LOW_HZ = 180;
export const TREBLE_HIGH_HZ = 1000;
export const WINDOW_OFFSETS = [-1, 0, 1, 2, 3, 4] as const;

const PITCH_CLASSES = 12;
const PITCH_NAME: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, F: 5, 'E#': 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
};

export interface MatcherState {
  index: number;
  heldMs: number;
  quietMs: number;
  /** Time since the last strum onset. Large when none has been heard. */
  onsetAgeMs: number;
  /** How long the next chord has been a better match than the current one. */
  sustainMs: number;
  /** How long the next chord has stayed above the chord-only confidence. */
  confirmMs: number;
  /** Probability of offsets -1, 0, +1, +2, +3, +4 around `index`. */
  probs: number[];
  bpm: number;
  onsetGaps: number[];
}

export interface LyricCue {
  chordIndex: number;
  at: number;
  phrase: boolean;
  words: number;
  now: number;
}

export interface MatcherObservation {
  bassChroma: number[];
  trebleChroma: number[];
  flux: number;
  gated: boolean;
  dt: number;
  templates: number[][];
  bassPcs: number[];
  margin: number;
  lyric?: LyricCue | null;
  vocalGate?: boolean;
  vocalActive?: boolean;
  lineStarts?: number[];
}

export interface MatcherDecision extends MatcherState {
  confidence: number;
  nextConfidence: number;
  hearingNext: boolean;
  advancedBy: number;
}

export interface FollowerFrame {
  chroma: number[];
  rms: number;
  flux: number;
  confidence: number;
  nextConfidence: number;
  hearingNext: boolean;
  gated: boolean;
  /** Fractional semitone drift from A4, in cents. */
  cents: number;
  bpm: number;
  /** Energy of the shared 16 kHz hop, used by the reference fingerprint. */
  vocal: number;
}

export interface FollowerStatus {
  listening: boolean;
  block: MicBlock | null;
}

export function rmsGate(sensitivity: number): number {
  const amount = clamp01(sensitivity);
  return 0.045 - amount * 0.041;
}

/** Follow the quiet level of the room without letting a strum become the new floor. */
export function nextNoiseFloor(floor: number, rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return floor > 0 ? floor : 0;
  if (!(floor > 0)) return rms;
  if (rms < floor) return floor * 0.6 + rms * 0.4;
  return floor * 0.997 + Math.min(rms, floor * 4) * 0.003;
}

/** Open the gate down toward the room noise. The sensitivity slider is still the ceiling. */
export function hearingGate(sensitivity: number, noiseFloor: number): number {
  const slider = rmsGate(sensitivity);
  if (!(noiseFloor > 0)) return slider * 0.45;
  return Math.min(slider, Math.max(noiseFloor * 2.2, slider * 0.2));
}

export interface MicCalibration {
  /** 0 to 1, same scale as `setSensitivity`. */
  sensitivity: number;
  noiseFloor: number;
}

/** Turn a quiet room sample and a strum sample into a gate that sits between them. */
export function levelsToCalibration(quiet: number[], played: number[]): MicCalibration | null {
  const noise = percentile(quiet, 0.5);
  const typical = percentile(played, 0.9);
  const peak = percentile(played, 1);
  const strum = typical > noise * 2.8 ? typical : peak;
  if (!(noise > 0) || !(strum > noise * 2.8)) return null;
  const target = Math.min(strum * 0.55, Math.max(noise * 2.4, 0.004));
  const sensitivity = clamp01((0.045 - target) / 0.041);
  return { sensitivity, noiseFloor: noise };
}

function percentile(values: number[], fraction: number): number {
  const sorted = values.filter((value) => value > 0).sort((left, right) => left - right);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)));
  return sorted[index] ?? 0;
}

export function rmsEnergy(time: ArrayLike<number>): number {
  if (time.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < time.length; index += 1) {
    const sample = time[index];
    sum += sample * sample;
  }
  return Math.sqrt(sum / time.length);
}

export function l2normalize(values: number[]): number[] {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum);
  if (norm === 0) return values.map(() => 0);
  return values.map((value) => value / norm);
}

export function cosineSimilarity(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function positiveFlux(current: ArrayLike<number>, previous: ArrayLike<number> | null): number {
  if (!previous) return 0;
  const length = Math.min(current.length, previous.length);
  let rise = 0;
  let total = 0;
  for (let index = 0; index < length; index += 1) {
    const value = current[index];
    const delta = value - previous[index];
    if (delta > 0) rise += delta;
    total += value;
  }
  if (total <= 1e-8) return 0;
  return rise / total;
}

export function extractChroma(power: ArrayLike<number>, sampleRate: number, fftSize: number): number[] {
  const chroma = emptyChroma();
  if (sampleRate <= 0 || fftSize <= 0 || power.length === 0) return chroma;
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.ceil(CHROMA_LOW_HZ / binHz));
  const end = Math.min(power.length - 1, Math.floor(CHROMA_HIGH_HZ / binHz));
  let peak = 0;
  for (let bin = start; bin <= end; bin += 1) peak = Math.max(peak, power[bin] ?? 0);
  if (peak <= 0) return chroma;
  const peakFloor = peak * PEAK_FLOOR;
  for (let bin = start; bin <= end; bin += 1) {
    const weight = power[bin] ?? 0;
    if (weight < peakFloor || !isSpectralPeak(power, bin)) continue;
    const freq = bin * binHz;
    if (freq < CHROMA_LOW_HZ) continue;
    const midi = 12 * Math.log2(freq / 440) + 69;
    chroma[mod12(Math.round(midi))] += weight * harmonicWeight(freq);
  }
  const noise = median(chroma);
  for (let index = 0; index < chroma.length; index += 1) chroma[index] = Math.max(0, chroma[index] - noise);
  return l2normalize(chroma);
}

export function extractBassChroma(power: ArrayLike<number>, sampleRate: number, fftSize: number, a4 = 440): number[] {
  const chroma = emptyChroma();
  if (sampleRate <= 0 || fftSize <= 0 || power.length === 0) return chroma;
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.ceil(BASS_LOW_HZ / binHz));
  const end = Math.min(Math.floor(power.length / 3) - 1, Math.floor(BASS_HIGH_HZ / binHz));
  for (let bin = start; bin <= end; bin += 1) {
    if (!isSpectralPeak(power, bin)) continue;
    const fundamental = power[bin] ?? 0;
    const second = power[bin * 2] ?? 0;
    const third = power[bin * 3] ?? 0;
    const weight = fundamental * Math.max(second, fundamental * 0.15) * Math.max(third, fundamental * 0.08);
    if (weight <= 0) continue;
    const midi = 12 * Math.log2((bin * binHz) / a4) + 69;
    chroma[mod12(Math.round(midi))] += weight;
  }
  return l2normalize(chroma);
}

export function extractTrebleChroma(power: ArrayLike<number>, sampleRate: number, fftSize: number, a4 = 440): number[] {
  const chroma = emptyChroma();
  if (sampleRate <= 0 || fftSize <= 0 || power.length === 0) return chroma;
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.ceil(TREBLE_LOW_HZ / binHz));
  const end = Math.min(power.length - 1, Math.floor(TREBLE_HIGH_HZ / binHz));
  let peak = 0;
  for (let bin = start; bin <= end; bin += 1) peak = Math.max(peak, power[bin] ?? 0);
  if (peak <= 0) return chroma;
  const floor = peak * PEAK_FLOOR;
  for (let bin = start; bin <= end; bin += 1) {
    const weight = power[bin] ?? 0;
    if (weight < floor || !isSpectralPeak(power, bin)) continue;
    const midi = 12 * Math.log2((bin * binHz) / a4) + 69;
    chroma[mod12(Math.round(midi))] += weight;
  }
  const noise = median(chroma);
  for (let index = 0; index < chroma.length; index += 1) chroma[index] = Math.max(0, chroma[index] - noise);
  return l2normalize(chroma);
}

/** Average fractional semitone error of strong peaks, clamped to half a semitone. */
export function measureTuningOffset(power: ArrayLike<number>, sampleRate: number, fftSize: number, a4 = 440): number | null {
  if (sampleRate <= 0 || fftSize <= 0 || power.length === 0) return null;
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.ceil(BASS_LOW_HZ / binHz));
  const end = Math.min(power.length - 1, Math.floor(TREBLE_HIGH_HZ / binHz));
  let peak = 0;
  for (let bin = start; bin <= end; bin += 1) peak = Math.max(peak, power[bin] ?? 0);
  if (peak <= 0) return null;
  let sum = 0;
  let count = 0;
  for (let bin = start; bin <= end; bin += 1) {
    const weight = power[bin] ?? 0;
    if (weight < peak * 0.35 || !isSpectralPeak(power, bin)) continue;
    const midi = 12 * Math.log2((bin * binHz) / a4) + 69;
    sum += midi - Math.round(midi);
    count += 1;
  }
  if (count < 2) return null;
  return Math.max(-0.5, Math.min(0.5, sum / count));
}

export function chordBassPitchClass(symbol: string): number | null {
  const match = /^([A-G](?:#|b)?)(?:[^/]*)(?:\/([A-G](?:#|b)?))?$/.exec(symbol.trim());
  if (!match) return null;
  return PITCH_NAME[match[2] || match[1]] ?? null;
}

/** 0.45 bass-root match + 0.55 full-register cosine. Templates are already capo- and transpose-shifted. */
export function chordScore(bassChroma: number[], trebleChroma: number[], template: number[], bassPc: number | null): number {
  const combined = emptyChroma();
  for (let index = 0; index < PITCH_CLASSES; index += 1) combined[index] = (bassChroma[index] ?? 0) + (trebleChroma[index] ?? 0);
  const cosine = cosineSimilarity(l2normalize(combined), template);
  let root = 0;
  if (bassPc != null && bassPc >= 0) {
    let peak = 0;
    for (const value of bassChroma) peak = Math.max(peak, value);
    root = peak > 0 ? (bassChroma[bassPc] ?? 0) / peak : 0;
  }
  return 0.45 * root + 0.55 * cosine;
}

export function mixChroma(sustain: number[], onset: number[], flux: number): number[] {
  if (flux < 0.12) return sustain;
  let energy = 0;
  for (const value of onset) energy += value;
  if (energy <= 0) return sustain;
  const mixed = sustain.map((value, index) => value * 0.6 + (onset[index] ?? 0) * 0.4);
  return l2normalize(mixed);
}

export function stepMatcher(state: MatcherState, observation: MatcherObservation): MatcherDecision {
  const index = clampIndex(state.index, observation.templates.length);
  const lyric = freshLyric(observation.lyric);
  if (lyric?.phrase && (lyric.chordIndex < index - 1 || lyric.chordIndex > index + 4)) {
    return moved(index, lyric.chordIndex - index, observation.templates.length, 0.9, state);
  }
  const onsetAgeMs = observation.flux >= ONSET_FLUX ? 0 : state.onsetAgeMs + observation.dt;
  const onsetGaps = state.onsetGaps.slice();
  let bpm = state.bpm;
  if (observation.flux >= ONSET_FLUX && state.onsetAgeMs >= 280 && state.onsetAgeMs < 2000) {
    onsetGaps.push(state.onsetAgeMs);
    if (onsetGaps.length > 6) onsetGaps.shift();
    if (onsetGaps.length >= 2) bpm = Math.max(48, Math.min(180, Math.round(60000 / median(onsetGaps))));
  }
  const carried = { ...state, bpm, onsetGaps };
  if (observation.gated || observation.templates.length === 0) {
    return {
      ...carried,
      index,
      heldMs: state.heldMs + observation.dt,
      quietMs: state.quietMs + observation.dt,
      onsetAgeMs,
      sustainMs: 0,
      confirmMs: 0,
      confidence: state.probs[1] ?? 0,
      nextConfidence: 0,
      hearingNext: false,
      advancedBy: 0,
    };
  }

  const scores = WINDOW_OFFSETS.map((offset) => {
    const at = index + offset;
    if (at < 0 || at >= observation.templates.length) return 0;
    return chordScore(observation.bassChroma, observation.trebleChroma, observation.templates[at] ?? emptyChroma(), observation.bassPcs[at] ?? null);
  });
  const prior = [0.05, 0.64, 0.18, 0.07, 0.04, 0.02];
  if (onsetAgeMs <= ONSET_WINDOW_MS) {
    prior[2] += 0.2;
    prior[1] = Math.max(0.2, prior[1] - 0.16);
  }
  if (lyric) {
    const bucket = lyric.chordIndex - index + 1;
    if (bucket >= 0 && bucket < prior.length) prior[bucket] += lyric.phrase ? 0.35 : 0.28;
  }
  const beatMs = bpm > 0 ? 60000 / bpm : 700;
  const heldMs = state.heldMs + observation.dt;
  if (heldMs < 500) {
    for (let bucket = 2; bucket < prior.length; bucket += 1) prior[bucket] *= 0.12;
    prior[1] += 0.3;
  } else if (heldMs > beatMs * 1.35 && onsetAgeMs > 300) {
    prior[2] += 0.1;
  }
  if (observation.vocalGate && !observation.vocalActive) {
    const wall = (observation.lineStarts ?? []).find((start) => start > index);
    if (wall != null) {
      for (let bucket = 0; bucket < WINDOW_OFFSETS.length; bucket += 1) {
        if (index + WINDOW_OFFSETS[bucket] >= wall) prior[bucket] *= 0.05;
      }
      prior[1] += 0.2;
    }
  }
  let posteriorSum = 0;
  const posterior = prior.map((weight, bucket) => {
    const value = weight * (0.18 + (scores[bucket] ?? 0));
    posteriorSum += value;
    return value;
  });
  const previous = state.probs.length === prior.length ? state.probs : stayProbabilities();
  let mixedSum = 0;
  const mixed = posterior.map((value, bucket) => {
    const next = (value / (posteriorSum || 1)) * 0.6 + (previous[bucket] ?? 0) * 0.4;
    mixedSum += next;
    return next;
  });
  const probs = mixed.map((value) => value / (mixedSum || 1));
  let best = 1;
  for (let bucket = 0; bucket < probs.length; bucket += 1) {
    if ((probs[bucket] ?? 0) > (probs[best] ?? 0)) best = bucket;
  }
  const confidence = probs[best] ?? 0;
  const stay = probs[1] ?? 0;
  const offset = WINDOW_OFFSETS[best] ?? 0;
  const base = {
    ...carried,
    index,
    heldMs,
    quietMs: 0,
    onsetAgeMs,
    sustainMs: (scores[2] ?? 0) > (scores[1] ?? 0) ? state.sustainMs + observation.dt : 0,
    confirmMs: 0,
    probs,
    confidence,
    nextConfidence: scores[2] ?? 0,
    hearingNext: (scores[2] ?? 0) > (scores[1] ?? 0),
    advancedBy: 0,
  };
  if (heldMs >= 500 && offset !== 0 && confidence >= 0.42 && confidence > stay + 0.06) {
    return moved(index, offset, observation.templates.length, confidence, { ...carried, probs });
  }
  return base;
}

export class ChordFollower {
  onFrame: ((frame: FollowerFrame) => void) | null = null;
  onAdvance: ((index: number) => void) | null = null;
  onStatus: ((status: FollowerStatus) => void) | null = null;

  private chordKey = '';
  private profiles: ChordProfile[] = [];
  private templates: number[][] = [];
  private vocalGate = false;
  private vocalUntil = 0;
  private lineStarts: number[] = [];
  private matcher: MatcherState = freshMatcher(0);
  private lyric: LyricCue | null = null;
  private sensitivity = 0.55;
  private noiseFloor = 0;
  private calibratedFloor = 0;
  private matching = true;
  private disposed = false;
  private bound = false;
  private lastTick = 0;
  readonly engine: AudioEngine;
  private readonly score = new ScoreFollower();
  private unsubscribe: (() => void) | null = null;
  private extractor: ChromaExtractor | null = null;

  constructor() {
    this.engine = new AudioEngine();
    this.engine.onStatus = (status) => {
      if (this.disposed) return;
      this.onStatus?.({ listening: status.listening, block: status.block });
    };
    this.engine.onCapture = () => {
      this.noiseFloor = this.calibratedFloor;
      this.matcher = freshMatcher(this.matcher.index);
      this.extractor?.reset();
      this.score.resetPath();
      this.lastTick = 0;
    };
    this.unsubscribe = this.engine.subscribe((frame) => {
      this.onPcm(frame);
    });
    if (typeof window === 'undefined') return;
    window.addEventListener('pagehide', this.onPageHide);
    this.bound = true;
  }

  setChords(chords: string[]): void {
    const key = chords.join('\u0000');
    if (key === this.chordKey) return;
    this.chordKey = key;
    this.profiles = chords.map((chord) => chordProfile(chord));
    this.templates = this.profiles.map((profile) => profile.pitch);
    this.score.setChart(this.profiles);
    this.matcher = freshMatcher(clampIndex(this.matcher.index, this.templates.length));
    this.score.setIndex(this.matcher.index);
  }

  setIndex(index: number): void {
    const next = clampIndex(index, this.templates.length);
    if (next === this.matcher.index) return;
    this.matcher = freshMatcher(next);
    this.score.setIndex(next);
  }

  setSensitivity(sensitivity: number): void {
    this.sensitivity = clamp01(sensitivity);
  }

  setNoiseFloor(floor: number): void {
    const next = Number.isFinite(floor) && floor > 0 ? floor : 0;
    this.calibratedFloor = next;
    this.noiseFloor = next;
  }

  /** Frames keep flowing, but chords do not advance. Used while measuring the room. */
  setMatching(enabled: boolean): void {
    this.matching = enabled;
  }

  setVocalGate(enabled: boolean): void {
    this.vocalGate = enabled;
  }

  setLineStarts(starts: number[]): void {
    this.lineStarts = starts;
  }

  hearVocal(now = Date.now()): void {
    this.vocalUntil = now + 2500;
  }

  get isListening(): boolean {
    return this.engine.isListening;
  }

  /** Rehearsal fingerprint. Passing null follows the chart templates again. */
  setReference(trace: ReferenceTrace | null): void {
    this.score.setReference(trace);
  }

  noteLyric(cue: Omit<LyricCue, 'now' | 'words'> & { words?: number } | null, now = Date.now()): void {
    if (!cue) {
      this.lyric = null;
      return;
    }
    this.lyric = { chordIndex: cue.chordIndex, at: cue.at, phrase: cue.phrase, words: cue.words ?? 1, now };
  }

  get index(): number {
    return this.matcher.index;
  }

  prepareFromGesture(): void {
    this.engine.prepareFromGesture();
  }

  resumeFromGesture(): void {
    this.engine.resumeFromGesture();
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.lastTick = 0;
    await this.engine.start();
  }

  pause(): void {
    this.lastTick = 0;
    this.engine.pause();
  }

  release(): void {
    this.engine.release();
    this.extractor?.reset();
    this.lastTick = 0;
    this.noiseFloor = this.calibratedFloor;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.engine.onStatus = null;
    this.engine.onCapture = null;
    this.release();
    this.engine.dispose();
    if (!this.bound || typeof window === 'undefined') return;
    this.bound = false;
    window.removeEventListener('pagehide', this.onPageHide);
  }

  private onPageHide = (): void => {
    this.release();
  };

  private onPcm(frame: PcmFrame): void {
    if (this.disposed || !this.engine.isListening) return;
    if (!(frame.sampleRate > 0) || frame.music.length === 0) return;
    const reading = this.extractorFor(frame).push(frame.music);
    const now = performance.now();
    const dt = this.lastTick === 0 ? ANALYSIS_INTERVAL_MS : now - this.lastTick;
    this.lastTick = now;
    const rms = frame.rms;
    const vocal = rmsEnergy(frame.speech);
    const trebleChroma = reading.cens;
    if (!this.matching) {
      const gated = rms < hearingGate(this.sensitivity, this.noiseFloor);
      this.onFrame?.({
        chroma: trebleChroma,
        rms,
        flux: reading.flux,
        confidence: 0,
        nextConfidence: 0,
        hearingNext: false,
        gated,
        cents: reading.cents,
        bpm: this.score.tempo,
        vocal,
      });
      return;
    }
    this.noiseFloor = nextNoiseFloor(this.noiseFloor, rms);
    const gated = rms < hearingGate(this.sensitivity, this.noiseFloor);
    const clock = Date.now();
    const lyric: LyricAlignment | null = this.lyric && clock - this.lyric.at <= LYRIC_DECAY_MS
      ? { ...this.lyric, now: clock }
      : null;
    if (!lyric) this.lyric = null;
    const wall = this.vocalGate && clock >= this.vocalUntil
      ? (this.lineStarts.find((start) => start > this.matcher.index) ?? null)
      : null;
    const decision = this.score.step({
      cens: trebleChroma,
      attack: reading.attack,
      bass: reading.bass,
      flux: reading.flux,
      vocalEnergy: vocal,
      voiced: clock < this.vocalUntil,
      dt,
      gated,
      lyric,
      now: clock,
      wall,
    });
    this.matcher.bpm = decision.bpm;
    if (decision.index !== this.matcher.index) {
      this.matcher = { ...this.matcher, index: decision.index, bpm: decision.bpm };
      this.lyric = null;
      this.onAdvance?.(decision.index);
    }
    this.onFrame?.({
      chroma: trebleChroma,
      rms,
      flux: reading.flux,
      confidence: decision.confidence,
      nextConfidence: decision.nextConfidence,
      hearingNext: decision.hearingNext,
      gated,
      cents: reading.cents,
      bpm: decision.bpm,
      vocal,
    });
  }

  private extractorFor(frame: PcmFrame): ChromaExtractor {
    const hop = frame.music.length;
    const current = this.extractor;
    if (current && current.sampleRate === frame.sampleRate && current.hopSize === hop) return current;
    const created = new ChromaExtractor({ sampleRate: frame.sampleRate, hopSize: hop });
    this.extractor = created;
    return created;
  }
}

function stayProbabilities(): number[] {
  return [0.05, 0.78, 0.09, 0.04, 0.03, 0.01];
}

function freshMatcher(index: number): MatcherState {
  return {
    index,
    heldMs: 0,
    quietMs: 0,
    onsetAgeMs: ONSET_WINDOW_MS + 1,
    sustainMs: 0,
    confirmMs: 0,
    probs: stayProbabilities(),
    bpm: 0,
    onsetGaps: [],
  };
}

function freshLyric(cue: LyricCue | null | undefined): LyricCue | null {
  if (!cue) return null;
  if (cue.now - cue.at > LYRIC_DECAY_MS) return null;
  return cue;
}

function harmonicWeight(freq: number): number {
  if (freq < FUNDAMENTAL_HZ) return FUNDAMENTAL_WEIGHT;
  if (freq <= HARMONIC_HZ) return 1;
  return 0.45;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function isSpectralPeak(power: ArrayLike<number>, bin: number): boolean {
  const value = power[bin] ?? 0;
  if (value <= 0) return false;
  const left = bin > 0 ? (power[bin - 1] ?? 0) : 0;
  const right = power[bin + 1] ?? 0;
  return value >= left && value > right;
}

function moved(index: number, by: number, length: number, confidence: number, state: MatcherState): MatcherDecision {
  const next = clampIndex(index + by, length);
  return {
    ...freshMatcher(next),
    bpm: state.bpm,
    onsetGaps: state.onsetGaps,
    confidence,
    nextConfidence: 0,
    hearingNext: false,
    advancedBy: next - index,
  };
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, index));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function emptyChroma(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function mod12(value: number): number {
  return ((value % PITCH_CLASSES) + PITCH_CLASSES) % PITCH_CLASSES;
}
