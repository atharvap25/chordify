import { chordToPitchClasses } from '../lib/musicTheory';

export const ANALYSIS_INTERVAL_MS = 60;
export const HOLD_COOLDOWN_MS = 700;
export const CONFIRM_FRAMES = 3;
export const CONFIDENCE_MARGIN = 0.08;
export const LOOKAHEAD_SIMILARITY = 0.62;
export const LOOKAHEAD_STEPS = 8;
export const SKIP_MARGIN = 0.06;
export const ONSET_FLUX = 0.32;
export const PASSING_ONSET_FLUX = 0.22;
export const PASSING_ONSET_MS = 280;
export const PASSING_SIMILARITY = 0.78;
export const REPEAT_TEMPLATE_SIMILARITY = 0.98;
export const QUIET_RESET_MS = 220;
export const BANDPASS_LOW_HZ = 80;
export const BANDPASS_HIGH_HZ = 2500;
export const CHROMA_LOW_HZ = 75;
export const CHROMA_HIGH_HZ = 2500;
export const PEAK_FLOOR = 0.08;

const PITCH_CLASSES = 12;

export interface MatcherState {
  index: number;
  /** Absolute chord index being confirmed, or -1 when nothing is pending. */
  candidate: number;
  streak: number;
  heldMs: number;
  quietMs: number;
}

export interface MatcherObservation {
  chroma: number[];
  flux: number;
  gated: boolean;
  dt: number;
  templates: number[][];
  margin: number;
  lookaheadThreshold: number;
}

export interface MatcherDecision extends MatcherState {
  confidence: number;
  advancedBy: number;
}

export interface FollowerFrame {
  chroma: number[];
  rms: number;
  flux: number;
  confidence: number;
  gated: boolean;
}

export type MicBlock = 'insecure' | 'denied' | 'missing' | 'failed';

export interface FollowerStatus {
  listening: boolean;
  block: MicBlock | null;
}

export function canOpenMicrophone(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}

export function currentMicBlock(): MicBlock | null {
  if (typeof window === 'undefined') return null;
  return canOpenMicrophone() ? null : 'insecure';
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
  const floor = peak * PEAK_FLOOR;
  for (let bin = start; bin <= end; bin += 1) {
    const weight = power[bin] ?? 0;
    if (weight < floor || !isSpectralPeak(power, bin)) continue;
    const freq = bin * binHz;
    if (freq <= 0) continue;
    const midi = 12 * Math.log2(freq / 440) + 69;
    chroma[mod12(Math.round(midi))] += weight;
  }
  return l2normalize(chroma);
}

export function mixChroma(sustain: number[], onset: number[], flux: number): number[] {
  if (flux < 0.12) return sustain;
  let energy = 0;
  for (const value of onset) energy += value;
  if (energy <= 0) return sustain;
  const mixed = sustain.map((value, index) => value * 0.6 + (onset[index] ?? 0) * 0.4);
  return l2normalize(mixed);
}

export function confirmFrames(distance: number): number {
  return CONFIRM_FRAMES + Math.min(2, Math.max(0, distance - 1));
}

export function stepMatcher(state: MatcherState, observation: MatcherObservation): MatcherDecision {
  const index = clampIndex(state.index, observation.templates.length);
  if (observation.gated || observation.templates.length === 0) {
    const quietMs = state.quietMs + observation.dt;
    const reset = observation.templates.length === 0 || quietMs >= QUIET_RESET_MS;
    return {
      index,
      candidate: reset ? -1 : state.candidate,
      streak: reset ? 0 : state.streak,
      heldMs: state.heldMs + observation.dt,
      quietMs: observation.templates.length === 0 ? 0 : quietMs,
      confidence: 0,
      advancedBy: 0,
    };
  }

  const templates = observation.templates;
  const currentTemplate = templates[index] ?? emptyChroma();
  const simCurrent = cosineSimilarity(observation.chroma, currentTemplate);
  const scores = forwardScores(observation.chroma, templates, index);
  const step = pickStep(scores, simCurrent, observation.margin, observation.lookaheadThreshold);
  const heldMs = state.heldMs + observation.dt;

  if (step > 0) {
    const candidate = index + step;
    const streak = state.candidate === candidate ? state.streak + 1 : 1;
    if (streak >= confirmFrames(step)) return moved(index, step, templates.length, scores[step - 1] ?? simCurrent);
    return {
      index,
      candidate,
      streak,
      heldMs,
      quietMs: 0,
      confidence: Math.max(simCurrent, scores[step - 1] ?? 0),
      advancedBy: 0,
    };
  }

  const onsetSkip = skipOnAttack(templates, index, observation, simCurrent, scores, state.heldMs);
  if (onsetSkip > 0) return moved(index, onsetSkip, templates.length, simCurrent);

  return {
    index,
    candidate: -1,
    streak: 0,
    heldMs,
    quietMs: 0,
    confidence: Math.max(simCurrent, ...scores, 0),
    advancedBy: 0,
  };
}

export class ChordFollower {
  onFrame: ((frame: FollowerFrame) => void) | null = null;
  onAdvance: ((index: number) => void) | null = null;
  onStatus: ((status: FollowerStatus) => void) | null = null;

  private chordKey = '';
  private templates: number[][] = [];
  private matcher: MatcherState = { index: 0, candidate: -1, streak: 0, heldMs: 0, quietMs: 0 };
  private sensitivity = 0.55;
  private noiseFloor = 0;
  private margin = CONFIDENCE_MARGIN;
  private lookaheadThreshold = LOOKAHEAD_SIMILARITY;
  private listening = false;
  private wantCapture = false;
  private block: MicBlock | null = null;
  private disposed = false;
  private bound = false;
  private raf = 0;
  private lastTick = 0;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private freq = new Float32Array(0);
  private time = new Float32Array(0);
  private powers = new Float32Array(0);
  private previousPowers = new Float32Array(0);
  private linear = new Float32Array(0);

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('pointerdown', this.onGesture, true);
    window.addEventListener('touchend', this.onGesture, true);
    window.addEventListener('keydown', this.onGesture, true);
    window.addEventListener('pagehide', this.onPageHide);
    this.bound = true;
  }

  setChords(chords: string[]): void {
    const key = chords.join('\u0000');
    if (key === this.chordKey) return;
    this.chordKey = key;
    this.templates = chords.map((chord) => chordToPitchClasses(chord));
    this.matcher = freshMatcher(clampIndex(this.matcher.index, this.templates.length));
  }

  setIndex(index: number): void {
    const next = clampIndex(index, this.templates.length);
    if (next === this.matcher.index) return;
    this.matcher = freshMatcher(next);
  }

  setSensitivity(sensitivity: number): void {
    this.sensitivity = clamp01(sensitivity);
  }

  get index(): number {
    return this.matcher.index;
  }

  prepareFromGesture(): void {
    if (this.disposed || !canOpenMicrophone()) return;
    if (!this.context || this.context.state === 'closed') this.context = new AudioContext();
    void this.context.resume();
  }

  resumeFromGesture(): void {
    if (!this.wantCapture) return;
    const context = this.context;
    if (!context || context.state !== 'suspended') return;
    void context.resume();
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    if (!canOpenMicrophone()) {
      this.fail('insecure');
      return;
    }
    this.wantCapture = true;

    let context = this.context;
    if (!context || context.state === 'closed') {
      context = new AudioContext();
      this.context = context;
    }
    const resumed = context.resume();
    if (this.listening) return;

    const live = this.stream?.getTracks().some((track) => track.readyState === 'live') ?? false;
    if (live && this.analyser) {
      try {
        await resumed;
      } catch {
        this.fail('failed');
        return;
      }
      if (this.disposed || this.context !== context) return;
      this.block = null;
      this.listening = true;
      this.armLoop();
      this.emitStatus();
      return;
    }

    let stream: MediaStream;
    try {
      const streamPromise = navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      });
      await resumed;
      stream = await streamPromise;
    } catch (error) {
      if (context.state !== 'closed') await context.close();
      if (this.context === context) this.context = null;
      this.fail(blockFromError(error));
      return;
    }

    if (this.disposed || this.context !== context) {
      stream.getTracks().forEach((track) => track.stop());
      if (context.state !== 'closed') await context.close();
      return;
    }

    this.stream = stream;
    const source = context.createMediaStreamSource(stream);
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    const center = Math.sqrt(BANDPASS_LOW_HZ * BANDPASS_HIGH_HZ);
    filter.frequency.value = center;
    filter.Q.value = center / (BANDPASS_HIGH_HZ - BANDPASS_LOW_HZ);
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(filter);
    filter.connect(analyser);
    this.analyser = analyser;
    this.freq = new Float32Array(analyser.frequencyBinCount);
    this.time = new Float32Array(analyser.fftSize);
    this.listening = true;
    this.block = null;
    this.noiseFloor = 0;
    this.matcher = freshMatcher(this.matcher.index);
    this.armLoop();
    this.emitStatus();
  }

  pause(): void {
    if (!this.listening) return;
    this.wantCapture = false;
    this.listening = false;
    cancelAnimationFrame(this.raf);
    void this.context?.suspend();
    this.emitStatus();
  }

  release(): void {
    this.wantCapture = false;
    this.listening = false;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.analyser = null;
    this.noiseFloor = 0;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') void context.close();
    if (!this.disposed) this.emitStatus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
    if (!this.bound || typeof window === 'undefined') return;
    this.bound = false;
    window.removeEventListener('pointerdown', this.onGesture, true);
    window.removeEventListener('touchend', this.onGesture, true);
    window.removeEventListener('keydown', this.onGesture, true);
    window.removeEventListener('pagehide', this.onPageHide);
  }

  private onGesture = (): void => {
    this.resumeFromGesture();
  };

  private onPageHide = (): void => {
    this.release();
  };

  private armLoop(): void {
    cancelAnimationFrame(this.raf);
    this.lastTick = 0;
    const loop = (now: number) => {
      if (!this.listening) return;
      this.raf = requestAnimationFrame(loop);
      if (this.lastTick !== 0 && now - this.lastTick < ANALYSIS_INTERVAL_MS) return;
      const dt = this.lastTick === 0 ? ANALYSIS_INTERVAL_MS : now - this.lastTick;
      this.lastTick = now;
      this.tick(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private tick(dt: number): void {
    const analyser = this.analyser;
    const context = this.context;
    if (!analyser || !context) return;
    analyser.getFloatFrequencyData(this.freq);
    analyser.getFloatTimeDomainData(this.time);
    const { chroma, flux } = this.readSpectrum(this.freq, context.sampleRate, analyser.fftSize);
    const rms = rmsEnergy(this.time);
    this.noiseFloor = nextNoiseFloor(this.noiseFloor, rms);
    const gated = rms < hearingGate(this.sensitivity, this.noiseFloor);
    const decision = stepMatcher(this.matcher, {
      chroma,
      flux,
      gated,
      dt,
      templates: this.templates,
      margin: this.margin,
      lookaheadThreshold: this.lookaheadThreshold,
    });
    this.matcher = decision;
    if (decision.advancedBy > 0) this.onAdvance?.(decision.index);
    this.onFrame?.({
      chroma,
      rms,
      flux,
      confidence: decision.confidence,
      gated,
    });
  }

  private readSpectrum(
    decibels: Float32Array,
    sampleRate: number,
    fftSize: number,
  ): { chroma: number[]; flux: number } {
    const binHz = sampleRate / fftSize;
    const start = Math.max(1, Math.ceil(CHROMA_LOW_HZ / binHz));
    const end = Math.min(decibels.length - 1, Math.floor(CHROMA_HIGH_HZ / binHz));
    const count = Math.max(0, end - start + 1);
    if (this.powers.length !== count) {
      this.powers = new Float32Array(count);
      this.previousPowers = new Float32Array(count);
    }
    if (this.linear.length !== decibels.length) this.linear = new Float32Array(decibels.length);
    const power = this.linear;
    power.fill(0);
    for (let bin = start; bin <= end; bin += 1) {
      const db = decibels[bin];
      const linear = Number.isFinite(db) ? 10 ** (db / 10) : 0;
      power[bin] = linear;
      this.powers[bin - start] = linear;
    }
    const flux = positiveFlux(this.powers, this.previousPowers);
    const onset = new Float32Array(power.length);
    for (let bin = start; bin <= end; bin += 1) {
      const rise = this.powers[bin - start] - this.previousPowers[bin - start];
      if (rise > 0) onset[bin] = rise;
    }
    this.previousPowers.set(this.powers);
    const sustain = extractChroma(power, sampleRate, fftSize);
    const attack = extractChroma(onset, sampleRate, fftSize);
    return { chroma: mixChroma(sustain, attack, flux), flux };
  }

  private fail(block: MicBlock): void {
    this.wantCapture = false;
    this.listening = false;
    this.block = block;
    this.emitStatus();
  }

  private emitStatus(): void {
    if (this.disposed) return;
    this.onStatus?.({ listening: this.listening, block: this.block });
  }
}

function freshMatcher(index: number): MatcherState {
  return { index, candidate: -1, streak: 0, heldMs: 0, quietMs: 0 };
}

function forwardScores(chroma: number[], templates: number[][], index: number): number[] {
  const last = Math.min(templates.length - 1, index + LOOKAHEAD_STEPS);
  const scores: number[] = [];
  for (let cursor = index + 1; cursor <= last; cursor += 1) {
    scores.push(cosineSimilarity(chroma, templates[cursor] ?? emptyChroma()));
  }
  return scores;
}

function pickStep(scores: number[], simCurrent: number, margin: number, floor: number): number {
  let best = 0;
  let bestAdjusted = simCurrent;
  for (let offset = 0; offset < scores.length; offset += 1) {
    const distance = offset + 1;
    const sim = scores[offset] ?? 0;
    const penalty = (distance - 1) * SKIP_MARGIN;
    const required = simCurrent + margin + penalty;
    if (sim < required) continue;
    if (distance > 1 && sim < floor) continue;
    let beatsBetween = true;
    for (let earlier = 0; earlier < offset; earlier += 1) {
      if (sim < (scores[earlier] ?? 0) + margin) {
        beatsBetween = false;
        break;
      }
    }
    if (!beatsBetween) continue;
    const adjusted = sim - penalty;
    if (adjusted > bestAdjusted) {
      bestAdjusted = adjusted;
      best = distance;
    }
  }
  return best;
}

function skipOnAttack(
  templates: number[][],
  index: number,
  observation: MatcherObservation,
  simCurrent: number,
  scores: number[],
  heldMs: number,
): number {
  const next = templates[index + 1];
  if (!next || simCurrent < 0.45) return 0;
  const same = cosineSimilarity(templates[index] ?? emptyChroma(), next);
  if (same >= REPEAT_TEMPLATE_SIMILARITY) {
    const onset = heldMs >= HOLD_COOLDOWN_MS && observation.flux >= ONSET_FLUX;
    return onset ? 1 : 0;
  }
  if (!isPassing(templates, index)) return 0;
  const simNext = scores[0] ?? 0;
  const onset =
    heldMs >= PASSING_ONSET_MS && observation.flux >= PASSING_ONSET_FLUX && simCurrent + 0.02 >= simNext;
  return onset ? 2 : 0;
}

function isPassing(templates: number[][], index: number): boolean {
  const current = templates[index];
  const next = templates[index + 1];
  const after = templates[index + 2];
  if (!current || !next || !after) return false;
  const toNext = cosineSimilarity(current, next);
  if (toNext >= REPEAT_TEMPLATE_SIMILARITY || toNext < PASSING_SIMILARITY) return false;
  return cosineSimilarity(current, after) >= PASSING_SIMILARITY;
}

function isSpectralPeak(power: ArrayLike<number>, bin: number): boolean {
  const value = power[bin] ?? 0;
  if (value <= 0) return false;
  const left = bin > 0 ? (power[bin - 1] ?? 0) : 0;
  const right = power[bin + 1] ?? 0;
  return value >= left && value > right;
}

function moved(index: number, by: number, length: number, confidence: number): MatcherDecision {
  const next = clampIndex(index + by, length);
  return {
    ...freshMatcher(next),
    confidence,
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

function blockFromError(error: unknown): MicBlock {
  if (!canOpenMicrophone()) return 'insecure';
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return 'denied';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') return 'missing';
  return 'failed';
}
