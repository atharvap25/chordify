import type { ChordProfile } from '../lib/musicTheory';
import type { ReferenceTrace } from './referenceTrace';

/** How far behind the cursor a hypothesis may sit. */
export const WINDOW_BACK = 1;
/** How far ahead the cursor may look, including one skip. */
export const WINDOW_AHEAD = 2;
/** A new chord has to lead this long before the highlight moves. */
export const COMMIT_MS = 160;
const ONSET_FLUX = 0.32;
const CLEAR_MARGIN = 0.12;
const NO_NEWS = 0.28;
const DEFAULT_HOLD_MS = 700;
const LYRIC_DECAY_MS = 1800;
const ATTACK_BLEND_MS = 180;

export interface LyricAlignment {
  chordIndex: number;
  at: number;
  phrase: boolean;
  words: number;
  now: number;
}

export interface ScoreObservation {
  /** Sustain chroma, CENS-smoothed. Scored against the harmonic template. */
  cens: number[];
  /** Strum chroma, about 80 ms, reset on the attack. Scored against pitch classes. */
  attack: number[];
  /** Bass-register chroma. The root lives here. */
  bass: number[];
  flux: number;
  /** Speech-band energy from the shared 16 kHz hop. */
  vocalEnergy: number;
  /** True while the lyric recognizer is producing words. */
  voiced: boolean;
  dt: number;
  gated: boolean;
  lyric: LyricAlignment | null;
  now: number;
  /** Chord index the path may not cross while nobody is singing. */
  wall: number | null;
}

export interface ScoreDecision {
  index: number;
  confidence: number;
  nextConfidence: number;
  hearingNext: boolean;
  bpm: number;
  advancedBy: number;
}

interface FollowerState {
  id: number;
  chordIndex: number;
}

interface Emit {
  harm: number;
  bass: number | null;
  value: number;
}

/**
 * Causal score follower for a known chord chart.
 * Ambiguous audio walks with the beat. Clear audio can veto that, including a bass note
 * that is still the chord the player has not left. One hop cannot move the highlight.
 */
export class ScoreFollower {
  private profiles: ChordProfile[] = [];
  private trace: ReferenceTrace | null = null;
  private holds = new Map<number, number>();
  private position = 0;
  private refPos = 0;
  private belief = new Map<number, number>();
  private holdMs = 0;
  private leadChord = -1;
  private leadMs = 0;
  private unmatchedMs = 0;
  private bpm = 0;
  private beatMs = 0;
  private onsetGaps: number[] = [];
  private onsetAge = 0;
  private heardOnset = false;
  private emits: Emit[] = [];
  private noNews = false;
  private wall: number | null = null;
  private lyricCue: LyricAlignment | null = null;

  get index(): number {
    return this.position;
  }

  get tempo(): number {
    return this.bpm;
  }

  setChart(profiles: ChordProfile[]): void {
    this.profiles = profiles;
    this.belief.clear();
    this.emits = [];
    if (profiles.length === 0) {
      this.position = 0;
      return;
    }
    if (this.position >= profiles.length) this.position = profiles.length - 1;
  }

  setReference(trace: ReferenceTrace | null): void {
    this.trace = trace && trace.frames.length > 0 ? trace : null;
    this.holds = this.trace ? holdsFrom(this.trace) : new Map();
    this.belief.clear();
    this.leadChord = -1;
    this.leadMs = 0;
    this.unmatchedMs = 0;
    this.refPos = this.anchorFrame(this.position);
    if (this.profiles.length > 0) this.belief.set(this.anchorId(this.position), 1);
  }

  setIndex(index: number): void {
    const next = clampIndex(index, this.profiles.length);
    if (next === this.position && this.belief.size > 0) return;
    this.position = next;
    this.refPos = this.anchorFrame(next);
    this.holdMs = 0;
    this.leadChord = -1;
    this.leadMs = 0;
    this.unmatchedMs = 0;
    this.belief = new Map(this.profiles.length > 0 ? [[this.anchorId(next), 1]] : []);
  }

  resetPath(): void {
    this.belief.clear();
    this.holdMs = 0;
    this.leadChord = -1;
    this.leadMs = 0;
    this.unmatchedMs = 0;
    this.heardOnset = false;
    this.onsetAge = 0;
    this.refPos = this.anchorFrame(this.position);
    if (this.profiles.length > 0) this.belief.set(this.anchorId(this.position), 1);
  }

  step(observation: ScoreObservation): ScoreDecision {
    this.holdMs += observation.dt;
    if (observation.gated) this.onsetAge += observation.dt;
    else this.trackTempo(observation.flux, observation.dt);
    const lyric = freshLyric(observation.lyric, observation.now);
    if (this.profiles.length === 0) return this.decide(0, 0, false, 0);
    if (lyric && lyric.words >= 3) {
      const before = this.position;
      this.commit(lyric.chordIndex);
      return this.decide(0.9, 0, false, this.position - before);
    }
    if (observation.gated) {
      this.leadChord = -1;
      this.leadMs = 0;
      return this.decide(0, 0, false, 0);
    }

    this.wall = observation.wall;
    this.lyricCue = lyric;
    this.emits = this.profiles.map((profile, index) => this.emitChord(index, observation, profile));
    let best = 0;
    for (const emit of this.emits) best = Math.max(best, emit.value);
    this.noNews = best < NO_NEWS;
    if (!this.noNews) {
      const harm = this.emits[this.position]?.harm ?? 0;
      if (harm < 0.4) this.unmatchedMs += observation.dt;
      else this.unmatchedMs = 0;
    }

    const states = this.statesFor();
    this.forward(states, observation);
    const before = this.position;
    const hearingNext = this.follow(states, observation.dt);
    const current = this.emits[this.position]?.value ?? 0;
    const next = this.emits[this.position + 1]?.value ?? 0;
    this.wall = null;
    this.lyricCue = null;
    return this.decide(current, next, hearingNext, this.position - before);
  }

  private follow(states: FollowerState[], dt: number): boolean {
    const mass = this.chordMass(states);
    let winner = this.position;
    let winMass = -1;
    for (const [chord, value] of mass) {
      // A tie keeps the later chord, so a repeat is taken forward rather than back.
      if (value > winMass || (value === winMass && chord > winner)) {
        winMass = value;
        winner = chord;
      }
    }
    const posMass = mass.get(this.position) ?? 0;
    if (winner === this.position || winMass < posMass + 0.04) {
      this.leadChord = -1;
      this.leadMs = 0;
      const frame = this.bestFrame(this.position, states);
      if (frame != null) this.refPos = frame;
      return false;
    }
    if (this.leadChord === winner) this.leadMs += dt;
    else {
      this.leadChord = winner;
      this.leadMs = dt;
    }
    const hearingNext = winner === this.position + 1 && this.leadMs >= 60;
    if (this.leadMs >= COMMIT_MS) this.commit(winner);
    return hearingNext && this.position !== winner;
  }

  private commit(chordIndex: number): void {
    const next = clampIndex(chordIndex, this.profiles.length);
    this.position = next;
    this.refPos = this.anchorFrame(next);
    this.holdMs = 0;
    this.leadChord = -1;
    this.leadMs = 0;
    this.unmatchedMs = 0;
    this.belief = new Map([[this.anchorId(next), 1]]);
  }

  private statesFor(): FollowerState[] {
    const low = Math.max(0, this.position - WINDOW_BACK);
    const high = Math.min(this.profiles.length - 1, this.position + WINDOW_AHEAD);
    if (!this.trace) {
      const states: FollowerState[] = [];
      for (let index = low; index <= high; index += 1) states.push({ id: index, chordIndex: index });
      return states;
    }
    const frames = this.trace.frames;
    const states: FollowerState[] = [];
    for (let id = 0; id < frames.length; id += 1) {
      const frame = frames[id];
      if (!frame || frame.chordIndex < low || frame.chordIndex > high) continue;
      if (frame.chordIndex === this.position && (id < this.refPos - 8 || id > this.refPos + 15)) continue;
      if (frame.chordIndex > this.position && id > this.refPos + 80) continue;
      if (frame.chordIndex < this.position && id < this.refPos - 40) continue;
      states.push({ id, chordIndex: frame.chordIndex });
    }
    if (states.some((state) => state.chordIndex === this.position)) return states;
    const fallback: FollowerState[] = [];
    for (let index = low; index <= high; index += 1) {
      fallback.push({ id: this.anchorFrame(index), chordIndex: index });
    }
    return fallback;
  }

  private forward(states: FollowerState[], observation: ScoreObservation): void {
    const byChord = new Map<number, FollowerState[]>();
    for (const state of states) {
      const list = byChord.get(state.chordIndex) ?? [];
      list.push(state);
      byChord.set(state.chordIndex, list);
    }
    let sources = states.filter((state) => (this.belief.get(state.id) ?? 0) > 0);
    if (sources.length === 0) {
      const anchor = states.find((state) => state.chordIndex === this.position) ?? states[0];
      if (!anchor) return;
      this.belief = new Map([[anchor.id, 1]]);
      sources = [anchor];
    }
    const incoming = new Map<number, number>();
    for (const from of sources) {
      const prev = this.belief.get(from.id) ?? 0;
      if (prev <= 0) continue;
      let chordSum = 0;
      const weights: { chord: number; weight: number }[] = [];
      for (const chord of byChord.keys()) {
        const weight = this.chordTransition(from.chordIndex, chord);
        if (weight <= 0) continue;
        weights.push({ chord, weight });
        chordSum += weight;
      }
      if (chordSum <= 0) continue;
      for (const { chord, weight } of weights) {
        const group = byChord.get(chord) ?? [];
        let biasSum = 0;
        const biases = group.map((to) => {
          const bias = frameBias(from, to, Boolean(this.trace));
          biasSum += bias;
          return bias;
        });
        if (biasSum <= 0) continue;
        const chordMass = prev * (weight / chordSum);
        for (let index = 0; index < group.length; index += 1) {
          const to = group[index];
          if (!to) continue;
          const share = (biases[index] ?? 0) / biasSum;
          const emit = this.forwardEmit(to, observation);
          incoming.set(to.id, (incoming.get(to.id) ?? 0) + chordMass * share * emit);
        }
      }
    }
    let total = 0;
    for (const value of incoming.values()) total += value;
    if (total <= 0) {
      this.belief = new Map([[this.anchorId(this.position), 1]]);
      return;
    }
    this.belief = new Map();
    for (const [id, value] of incoming) {
      if (value > 0) this.belief.set(id, value / total);
    }
  }

  private forwardEmit(state: FollowerState, observation: ScoreObservation): number {
    if (this.noNews) return 0.5;
    const chart = this.emits[state.chordIndex]?.value ?? 0;
    const frame = this.trace?.frames[state.id];
    if (!this.trace || !frame) return chart;
    const sim = cosine(observation.cens, frame.cens);
    const vocal = 1 - Math.min(1, Math.abs(observation.vocalEnergy - frame.vocal) / 0.08);
    return clamp01(chart * 0.7 + sim * 0.2 + vocal * 0.1);
  }

  private chordTransition(fromChord: number, toChord: number): number {
    const step = toChord - fromChord;
    if (step < -1 || step > 2) return 0;
    if (this.wall != null && toChord >= this.wall && toChord !== this.position) return 0.02;
    if (fromChord !== this.position) {
      const dest = this.emits[fromChord];
      const current = this.emits[this.position];
      const vetoed = Boolean(current && dest && bassVeto(current, dest));
      const confirming = fromChord === this.leadChord && this.leadMs > 0 && !vetoed;
      if (step === 0) return confirming ? 5 : 0.35;
      if (toChord === this.position) return confirming ? 1.6 : 5;
      return 0.05;
    }
    return this.committedMove(step, toChord);
  }

  private committedMove(step: number, toChord: number): number {
    const current = this.emits[this.position];
    const dest = this.emits[toChord];
    const expected = this.expectedHold(this.position);
    const early = this.holdMs < expected * 0.5;
    const due = this.holdMs >= expected;
    const veto = Boolean(current && dest && bassVeto(current, dest));
    const destValue = dest?.value ?? 0;
    const currentValue = current?.value ?? 0;
    const clearlyNext = !this.noNews && !veto && destValue > currentValue + CLEAR_MARGIN;
    const clearlyStay = this.noNews || veto || destValue + CLEAR_MARGIN < currentValue;

    if (step === 0) {
      if (early || clearlyStay) return 8;
      if (clearlyNext) return 1.2;
      if (due) return 2;
      return 5;
    }
    if (step === 1) {
      if (this.noNews || early) return 0.35;
      if (clearlyStay) return 0.4;
      if (clearlyNext) return 6;
      if (due) return 5;
      return 0.8;
    }
    if (step === 2) {
      if (!this.allowSkip(toChord)) return 0.05;
      if (clearlyStay || this.noNews) return 0.15;
      return clearlyNext || due ? 3.5 : 0.4;
    }
    // The same chord again is ahead, or this slot is already that chord. Rewinding would
    // land on an earlier copy of the sound the player is still making.
    if (this.sameProfile(toChord, this.position) || this.sameProfile(toChord, this.position + 1)) return 0.15;
    const trebleAgrees = Boolean(current && dest && dest.harm > current.harm + 0.08);
    const bassAgrees = Boolean(
      dest && dest.bass != null && dest.bass >= 0.6 && (current?.bass == null || current.bass <= 0.45),
    );
    if (!this.noNews && trebleAgrees && bassAgrees) return 5;
    return 0.15;
  }

  private sameProfile(left: number, right: number): boolean {
    const a = this.profiles[left];
    const b = this.profiles[right];
    if (!a || !b || a.root == null || b.root == null) return false;
    if (a.root !== b.root || a.bassPc !== b.bassPc || a.fifth !== b.fifth) return false;
    for (let pc = 0; pc < 12; pc += 1) {
      if (Math.abs((a.pitch[pc] ?? 0) - (b.pitch[pc] ?? 0)) > 1e-6) return false;
    }
    return true;
  }

  private allowSkip(toChord: number): boolean {
    if (this.lyricCue && this.lyricCue.chordIndex === toChord && this.lyricCue.words >= 1) return true;
    if (this.unmatchedMs >= this.expectedHold(this.position) * 2) return true;
    const dest = this.emits[toChord];
    const current = this.emits[this.position];
    return Boolean(dest?.bass != null && dest.bass >= 0.65 && (current?.bass == null || current.bass <= 0.35));
  }

  private emitChord(index: number, observation: ScoreObservation, profile: ChordProfile): Emit {
    if (profile.root == null && profile.pitch.every((value) => value === 0)) return { harm: 0, bass: null, value: 0 };
    const sustain = forgivingScore(observation.cens, profile.harmonic, profile);
    const attackEnergy = energyOf(observation.attack);
    const attack = attackEnergy > 1e-5 ? forgivingScore(observation.attack, profile.pitch, profile) : sustain;
    const attackWeight = this.onsetAge <= ATTACK_BLEND_MS ? 0.7 : 0.35;
    let harm = attackWeight * attack + (1 - attackWeight) * sustain;
    const bass = bassMatch(observation.bass, profile.bassPc);
    let value = bass == null ? harm : harm * (0.55 + 0.45 * bass);
    // The low note is still this chord even when the upper notes are messy or early.
    if (bass != null && bass >= 0.65) value = Math.max(value, 0.42);
    if (this.lyricCue && this.lyricCue.words < 3 && this.lyricCue.chordIndex === index) {
      harm = Math.min(1, harm + 0.05);
      value = Math.min(1, value + 0.08);
    }
    return { harm: clamp01(harm), bass, value: clamp01(value) };
  }

  private expectedHold(chordIndex: number): number {
    const traced = this.holds.get(chordIndex);
    if (traced && traced > 0) return Math.max(280, traced);
    if (this.beatMs > 0) return this.beatMs;
    return DEFAULT_HOLD_MS;
  }

  private trackTempo(flux: number, dt: number): void {
    if (flux >= ONSET_FLUX) {
      if (this.heardOnset) {
        const gap = this.onsetAge + dt;
        // Short gaps are eighths and sixteenths. tactusMs folds them up into the quarter.
        if (gap >= 90 && gap < 2000) {
          this.onsetGaps.push(gap);
          if (this.onsetGaps.length > 8) this.onsetGaps.shift();
          this.beatMs = tactusMs(median(this.onsetGaps));
          if (this.beatMs > 0) this.bpm = Math.max(48, Math.min(180, Math.round(60000 / this.beatMs)));
        }
      }
      this.heardOnset = true;
      this.onsetAge = 0;
      return;
    }
    this.onsetAge += dt;
  }

  private chordMass(states: FollowerState[]): Map<number, number> {
    const mass = new Map<number, number>();
    for (const state of states) mass.set(state.chordIndex, (mass.get(state.chordIndex) ?? 0) + (this.belief.get(state.id) ?? 0));
    return mass;
  }

  private bestFrame(chordIndex: number, states: FollowerState[]): number | null {
    let bestId: number | null = null;
    let best = -1;
    for (const state of states) {
      if (state.chordIndex !== chordIndex) continue;
      const probability = this.belief.get(state.id) ?? 0;
      if (probability > best) {
        best = probability;
        bestId = state.id;
      }
    }
    return bestId;
  }

  private anchorId(chordIndex: number): number {
    return this.trace ? this.anchorFrame(chordIndex) : chordIndex;
  }

  private anchorFrame(chordIndex: number): number {
    const frames = this.trace?.frames;
    if (!frames) return chordIndex;
    for (let id = 0; id < frames.length; id += 1) {
      if (frames[id]?.chordIndex === chordIndex) return id;
    }
    return 0;
  }

  private decide(confidence: number, nextConfidence: number, hearingNext: boolean, advancedBy: number): ScoreDecision {
    return {
      index: this.position,
      confidence: clamp01(confidence),
      nextConfidence: clamp01(nextConfidence),
      hearingNext,
      bpm: this.bpm,
      advancedBy,
    };
  }
}

function frameBias(from: FollowerState, to: FollowerState, trace: boolean): number {
  if (!trace) return 1;
  if (to.chordIndex >= from.chordIndex && to.id < from.id - 2) return 0;
  if (to.id >= from.id && to.id <= from.id + 5) return 1.5;
  return 0.55;
}

function bassVeto(current: Emit, dest: Emit): boolean {
  return current.bass != null && dest.bass != null && current.bass >= 0.65 && dest.bass <= 0.35;
}

/** Reward chord tones, go easy on a stray melody note, and ignore the quiet bins. */
function forgivingScore(chroma: number[], template: number[], profile: ChordProfile): number {
  const energy = energyOf(chroma);
  if (energy < 1e-5) return 0;
  let maxTemplate = 0;
  for (const value of template) maxTemplate = Math.max(maxTemplate, value);
  if (maxTemplate <= 0) return 0;
  const mask = maxTemplate * 0.18;
  let reward = 0;
  let penalty = 0;
  for (let pc = 0; pc < 12; pc += 1) {
    const amount = Math.max(0, chroma[pc] ?? 0);
    if (amount < energy * 0.06) continue;
    if ((template[pc] ?? 0) >= mask) {
      let weight = 0.9;
      if (pc === profile.root) weight = 1.45;
      else if (pc === profile.fifth) weight = 1.25;
      reward += weight * amount;
    } else {
      penalty += 0.4 * amount;
    }
  }
  return clamp01((reward - penalty) / (energy * 1.35));
}

function bassMatch(bass: number[], bassPc: number | null): number | null {
  if (bassPc == null) return null;
  let peak = 0;
  let sum = 0;
  for (const value of bass) {
    const mag = Math.max(0, value);
    sum += mag;
    peak = Math.max(peak, mag);
  }
  if (sum < 1e-4 || peak < 1e-4) return null;
  return Math.max(0, bass[bassPc] ?? 0) / peak;
}

function energyOf(values: number[]): number {
  let sum = 0;
  for (const value of values) sum += Math.max(0, value);
  return sum;
}

/** Quarter-note period in 60–160 BPM. Eighths and sixteenths fold up into that beat. */
function tactusMs(gap: number): number {
  if (!(gap > 0)) return 0;
  for (const multiple of [1, 2, 4]) {
    const period = gap * multiple;
    if (period >= 375 && period <= 1000) return period;
  }
  let period = gap;
  while (period < 375) period *= 2;
  while (period > 1000) period /= 2;
  return period;
}

function holdsFrom(trace: ReferenceTrace): Map<number, number> {
  const runs = new Map<number, number[]>();
  const frames = trace.frames;
  let start = 0;
  for (let index = 1; index <= frames.length; index += 1) {
    const boundary = index === frames.length || frames[index]?.chordIndex !== frames[start]?.chordIndex;
    if (!boundary) continue;
    const first = frames[start];
    const last = frames[index - 1];
    if (first && last) {
      const list = runs.get(first.chordIndex) ?? [];
      list.push(Math.max(100, last.t - first.t));
      runs.set(first.chordIndex, list);
    }
    start = index;
  }
  const holds = new Map<number, number>();
  for (const [chordIndex, list] of runs) holds.set(chordIndex, median(list));
  return holds;
}

function freshLyric(lyric: LyricAlignment | null, now: number): LyricAlignment | null {
  if (!lyric) return null;
  if (now - lyric.at > LYRIC_DECAY_MS) return null;
  return lyric;
}

function cosine(left: number[], right: number[]): number {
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

function median(values: number[]): number {
  const sorted = values.slice().sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, index));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
