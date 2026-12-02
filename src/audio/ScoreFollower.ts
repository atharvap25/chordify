import type { ReferenceTrace } from './referenceTrace';

export const WINDOW_BACK = 2;
export const WINDOW_AHEAD = 6;
export const CENS_WEIGHT = 0.52;
export const VOCAL_WEIGHT = 0.3;
export const TEMPO_WEIGHT = 0.18;
const LYRIC_DECAY_MS = 1800;

export interface LyricAlignment {
  chordIndex: number;
  at: number;
  phrase: boolean;
  words: number;
  now: number;
}

export interface ScoreObservation {
  cens: number[];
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

interface Slot {
  id: number;
  chordIndex: number;
  cens: number[];
  vocal: number;
}

/**
 * Online DTW over a short band of song states.
 * With a rehearsal trace, the path walks that recording. Otherwise each state is the sounding chord.
 */
export class ScoreFollower {
  private templates: number[][] = [];
  private trace: ReferenceTrace | null = null;
  private holds = new Map<number, number>();
  private position = 0;
  private refPos = 0;
  private acc = new Map<number, number>();
  private holdMs = 0;
  private bpm = 0;
  private onsetGaps: number[] = [];
  private onsetAge = 1000;
  private wanted = -1;
  private wantedCount = 0;

  get index(): number {
    return this.position;
  }

  get tempo(): number {
    return this.bpm;
  }

  setTemplates(templates: number[][]): void {
    this.templates = templates;
    if (templates.length === 0) {
      this.position = 0;
      this.acc.clear();
      return;
    }
    if (this.position >= templates.length) this.setIndex(templates.length - 1);
  }

  setReference(trace: ReferenceTrace | null): void {
    this.trace = trace && trace.frames.length > 0 ? trace : null;
    this.holds = this.trace ? holdsFrom(this.trace) : new Map();
    this.acc.clear();
    this.refPos = this.anchorFrame(this.position);
    this.wanted = -1;
    this.wantedCount = 0;
  }

  setIndex(index: number): void {
    const next = clampIndex(index, this.templates.length);
    if (next === this.position && this.acc.size > 0) return;
    this.position = next;
    this.refPos = this.anchorFrame(next);
    this.acc.clear();
    this.holdMs = 0;
    this.wanted = -1;
    this.wantedCount = 0;
  }

  resetPath(): void {
    this.acc.clear();
    this.holdMs = 0;
    this.wanted = -1;
    this.wantedCount = 0;
    this.refPos = this.anchorFrame(this.position);
  }

  step(observation: ScoreObservation): ScoreDecision {
    this.holdMs += observation.dt;
    this.trackTempo(observation.flux, observation.dt);
    const lyric = freshLyric(observation.lyric, observation.now);
    if (observation.gated || this.templates.length === 0) {
      return this.decide(0, 0, false, 0);
    }

    const slots = this.candidates(lyric);
    if (slots.length === 0) return this.decide(0, 0, false, 0);
    const nextAcc = new Map<number, number>();
    let best = slots[0] ?? null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const slot of slots) {
      const local = this.localCost(slot, observation, lyric);
      const stay = this.acc.get(slot.id);
      const previous = this.acc.get(slot.id - 1);
      const skip = this.acc.get(slot.id - 2);
      const incoming = Math.min(
        stay ?? Number.POSITIVE_INFINITY,
        (previous ?? Number.POSITIVE_INFINITY) + 0.02,
        (skip ?? Number.POSITIVE_INFINITY) + 0.06,
      );
      const base = Number.isFinite(incoming) ? incoming : slot.chordIndex === this.position ? 0 : 0.45;
      const total = base + local;
      nextAcc.set(slot.id, total);
      if (!best || total < bestCost) {
        best = slot;
        bestCost = total;
      }
    }
    let floor = Number.POSITIVE_INFINITY;
    for (const cost of nextAcc.values()) floor = Math.min(floor, cost);
    this.acc = new Map([...nextAcc].map(([id, cost]) => [id, cost - floor]));
    const before = this.position;
    if (best) this.follow(best, bestCost - floor, lyric);
    const currentDistance = this.distanceAt(this.position, observation.cens);
    const nextDistance = this.distanceAt(this.position + 1, observation.cens);
    return this.decide(1 - currentDistance, 1 - nextDistance, nextDistance + 0.05 < currentDistance, this.position - before);
  }

  private follow(best: Slot, bestCost: number, lyric: LyricAlignment | null): void {
    const confirmed = Boolean(lyric && lyric.words >= 3 && lyric.chordIndex === best.chordIndex);
    if (best.chordIndex === this.position) {
      this.refPos = best.id;
      this.wanted = -1;
      this.wantedCount = 0;
      return;
    }
    const currentCost = this.bestCostFor(this.position);
    if (!confirmed && !(bestCost + 0.05 < currentCost)) {
      this.wanted = -1;
      this.wantedCount = 0;
      return;
    }
    if (confirmed) {
      this.commit(best);
      return;
    }
    if (this.wanted === best.chordIndex) this.wantedCount += 1;
    else {
      this.wanted = best.chordIndex;
      this.wantedCount = 1;
    }
    if (this.wantedCount >= 2) this.commit(best);
  }

  private commit(slot: Slot): void {
    this.position = slot.chordIndex;
    this.refPos = slot.id;
    this.holdMs = 0;
    this.wanted = -1;
    this.wantedCount = 0;
  }

  private candidates(lyric: LyricAlignment | null): Slot[] {
    const low = this.position - WINDOW_BACK;
    const high = this.position + WINDOW_AHEAD;
    const confirmed = lyric && lyric.words >= 3 ? lyric.chordIndex : null;
    const inBand = (chordIndex: number) => (chordIndex >= low && chordIndex <= high) || chordIndex === confirmed;
    if (this.trace) {
      const slots: Slot[] = [];
      const frames = this.trace.frames;
      for (let id = 0; id < frames.length; id += 1) {
        const frame = frames[id];
        if (!frame || !inBand(frame.chordIndex)) continue;
        slots.push({ id, chordIndex: frame.chordIndex, cens: frame.cens, vocal: frame.vocal });
      }
      return slots;
    }
    const slots: Slot[] = [];
    for (let index = 0; index < this.templates.length; index += 1) {
      if (!inBand(index)) continue;
      slots.push({ id: index, chordIndex: index, cens: this.templates[index] ?? [], vocal: 0 });
    }
    return slots;
  }

  private localCost(slot: Slot, observation: ScoreObservation, lyric: LyricAlignment | null): number {
    const harmonic = harmonicDistance(observation.cens, slot.cens);
    const vocal = this.vocalCost(slot, observation, lyric);
    const tempo = this.tempoCost(slot, lyric);
    let cost = CENS_WEIGHT * harmonic + VOCAL_WEIGHT * vocal + TEMPO_WEIGHT * tempo;
    const confirmed = Boolean(lyric && lyric.words >= 3 && lyric.chordIndex === slot.chordIndex);
    const chordStep = slot.chordIndex - this.position;
    if (!confirmed && chordStep < 0) cost += 0.8;
    if (!confirmed && chordStep > 2) cost += 0.35 * (chordStep - 2);
    if (observation.wall != null && slot.chordIndex >= observation.wall) cost += 0.7;
    return cost;
  }

  private vocalCost(slot: Slot, observation: ScoreObservation, lyric: LyricAlignment | null): number {
    let phonetic = 0.45;
    if (lyric) {
      const gap = Math.abs(slot.chordIndex - lyric.chordIndex);
      if (gap === 0) phonetic = lyric.words >= 3 ? 0.02 : 0.1;
      else if (gap === 1) phonetic = 0.38;
      else phonetic = 0.95;
    } else if (observation.voiced && slot.chordIndex === this.position + 1) {
      phonetic = 0.4;
    }
    if (!this.trace) return phonetic;
    const gap = Math.min(1, Math.abs(observation.vocalEnergy - slot.vocal) / 0.08);
    return phonetic * 0.65 + gap * 0.35;
  }

  private tempoCost(slot: Slot, lyric: LyricAlignment | null): number {
    const confirmed = Boolean(lyric && lyric.words >= 3 && lyric.chordIndex === slot.chordIndex);
    if (confirmed) return 0.05;
    const chordStep = slot.chordIndex - this.position;
    const frameStep = slot.id - this.refPos;
    const expected = this.holds.get(this.position) ?? (this.bpm > 0 ? 60000 / this.bpm : 700);
    if (chordStep < 0 || frameStep < -3) return 0.95;
    if (chordStep === 0) {
      if (this.holdMs > expected * 1.35) return 0.4;
      return frameStep > 25 ? 0.28 : 0.08;
    }
    if (chordStep === 1) return this.holdMs < expected * 0.4 ? 0.78 : 0.16;
    if (chordStep === 2) return 0.55;
    return Math.min(1, 0.7 + (chordStep - 2) * 0.08);
  }

  private distanceAt(chordIndex: number, cens: number[]): number {
    if (this.trace) {
      let best = 1;
      let found = false;
      for (const frame of this.trace.frames) {
        if (frame.chordIndex !== chordIndex) continue;
        found = true;
        best = Math.min(best, harmonicDistance(cens, frame.cens));
      }
      if (found) return best;
    }
    const template = this.templates[chordIndex];
    if (!template) return 1;
    return harmonicDistance(cens, template);
  }

  private bestCostFor(chordIndex: number): number {
    let best = Number.POSITIVE_INFINITY;
    const frames = this.trace?.frames;
    if (frames) {
      for (let id = 0; id < frames.length; id += 1) {
        if (frames[id]?.chordIndex !== chordIndex) continue;
        best = Math.min(best, this.acc.get(id) ?? Number.POSITIVE_INFINITY);
      }
      return best;
    }
    return this.acc.get(chordIndex) ?? Number.POSITIVE_INFINITY;
  }

  private anchorFrame(chordIndex: number): number {
    const frames = this.trace?.frames;
    if (!frames) return chordIndex;
    for (let id = 0; id < frames.length; id += 1) {
      if (frames[id]?.chordIndex === chordIndex) return id;
    }
    return 0;
  }

  private trackTempo(flux: number, dt: number): void {
    if (flux >= 0.32) {
      if (this.onsetAge >= 280 && this.onsetAge < 2000) {
        this.onsetGaps.push(this.onsetAge);
        if (this.onsetGaps.length > 6) this.onsetGaps.shift();
        if (this.onsetGaps.length >= 2) {
          const beat = median(this.onsetGaps);
          if (beat > 0) this.bpm = Math.max(48, Math.min(180, Math.round(60000 / beat)));
        }
      }
      this.onsetAge = 0;
      return;
    }
    this.onsetAge += dt;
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

function freshLyric(lyric: LyricAlignment | null, now: number): LyricAlignment | null {
  if (!lyric) return null;
  if (now - lyric.at > LYRIC_DECAY_MS) return null;
  return lyric;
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

function harmonicDistance(live: number[], expected: number[]): number {
  return 1 - Math.max(0, Math.min(1, cosine(live, expected)));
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
