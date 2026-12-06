/** Constant-Q bins per octave. Three bins per semitone, so tuning can move inside a pitch class. */
export const CQT_BINS_PER_OCTAVE = 36;
/** D2, low enough for a dropped guitar. */
export const CQT_F_MIN = 73;
/** D6, high enough to cover open-position chord tones without the pick noise above them. */
export const CQT_F_MAX = 1175;
export const CQT_BIN_COUNT = Math.floor(CQT_BINS_PER_OCTAVE * Math.log2(CQT_F_MAX / CQT_F_MIN)) + 1;
/** Temporal median that rejects a one-frame pick scrape. */
export const HPSS_FRAMES = 5;
/** CENS smoothing window. */
export const CENS_WINDOW_MS = 250;
/** Short chroma around a strum. Long enough to catch the attack, short enough not to smear the change. */
export const ATTACK_WINDOW_MS = 80;
/** Hop-energy rise that starts a new attack window. */
export const ATTACK_ONSET_FLUX = 0.32;
/** Gómez / denote log compression, so one loud string does not hide the third. */
const LOG_COMPRESSION = 100;
const BASS_F_MAX = 220;
const PEAK_FLOOR = 0.08;
const FREQ_MEDIAN_RADIUS = 8;

const CQT_FREQS = new Float64Array(CQT_BIN_COUNT);
for (let bin = 0; bin < CQT_BIN_COUNT; bin += 1) {
  CQT_FREQS[bin] = CQT_F_MIN * 2 ** (bin / CQT_BINS_PER_OCTAVE);
}

export interface ChromaReading {
  /** 12-bin CENS vector, L2-normalized and smoothed over {@link CENS_WINDOW_MS}. */
  cens: number[];
  /** Log-compressed HPCP averaged over {@link ATTACK_WINDOW_MS}, reset on a strum. */
  attack: number[];
  /** Bass-register HPCP run through the same CENS window. */
  bass: number[];
  /** Tuning drift from A440, in cents. */
  cents: number;
  a4: number;
  /** Positive spectral flux of the raw constant-Q magnitudes, before the harmonic mask. */
  flux: number;
}

interface Peak {
  freq: number;
  mag: number;
  series: number;
}

export class ChromaExtractor {
  readonly sampleRate: number;
  readonly hopSize: number;
  private readonly fftSize: number;
  private readonly fft: Fft;
  private readonly hann: Float32Array;
  private readonly ring: Float32Array;
  private readonly time: Float32Array;
  private readonly fftReal: Float32Array;
  private readonly fftImag: Float32Array;
  private readonly raw = new Float32Array(CQT_BIN_COUNT);
  private readonly previous = new Float32Array(CQT_BIN_COUNT);
  private readonly medianTime = new Float32Array(CQT_BIN_COUNT);
  private readonly percussive = new Float32Array(CQT_BIN_COUNT);
  private readonly harmonic = new Float32Array(CQT_BIN_COUNT);
  private readonly history: Float32Array[];
  private readonly timeScratch = new Float32Array(HPSS_FRAMES);
  private readonly freqScratch = new Float32Array(FREQ_MEDIAN_RADIUS * 2 + 1);
  private readonly weightOffset: Uint32Array;
  private readonly weightLength: Uint32Array;
  private readonly weightBin: Uint32Array;
  private readonly weightValue: Float32Array;
  private readonly fullCens: CensSmoother;
  private readonly attackAvg: AttackAverage;
  private readonly bassCens: CensSmoother;
  private ringPos = 0;
  private seen = 0;
  private historyCount = 0;
  private historyPos = 0;
  private havePrevious = false;
  private lastHop = 0;
  private tuning = 0;
  private a4 = 440;

  constructor(options: { sampleRate: number; hopSize?: number }) {
    const sampleRate = options.sampleRate;
    if (!(sampleRate > 0)) throw new Error('ChromaExtractor needs a positive sample rate');
    const hopSize = options.hopSize && options.hopSize > 0 ? options.hopSize : 2048;
    this.sampleRate = sampleRate;
    this.hopSize = hopSize;
    this.fftSize = chooseFftSize(sampleRate);
    this.fft = new Fft(this.fftSize);
    this.hann = hannWindow(this.fftSize);
    this.ring = new Float32Array(this.fftSize);
    this.time = new Float32Array(this.fftSize);
    this.fftReal = new Float32Array(this.fftSize);
    this.fftImag = new Float32Array(this.fftSize);
    this.history = Array.from({ length: HPSS_FRAMES }, () => new Float32Array(CQT_BIN_COUNT));
    const weights = buildWeights(sampleRate, this.fftSize);
    this.weightOffset = weights.offset;
    this.weightLength = weights.length;
    this.weightBin = weights.bin;
    this.weightValue = weights.value;
    const hopMs = (hopSize / sampleRate) * 1000;
    const width = hopMs > 0 ? Math.max(1, Math.round(CENS_WINDOW_MS / hopMs)) : 1;
    const attackWidth = hopMs > 0 ? Math.max(1, Math.round(ATTACK_WINDOW_MS / hopMs)) : 1;
    this.fullCens = new CensSmoother(width);
    this.attackAvg = new AttackAverage(attackWidth);
    this.bassCens = new CensSmoother(width);
  }

  push(frame: Float32Array): ChromaReading {
    this.append(frame);
    this.loadWindow();
    this.fftReal.set(this.time);
    this.fftImag.fill(0);
    this.fft.transform(this.fftReal, this.fftImag);
    this.measure(this.raw);
    const spectral = this.havePrevious ? positiveFlux(this.raw, this.previous) : 0;
    // The constant-Q window is long and Hann-tapered, so a strum sitting in the newest hop
    // barely moves it. The hop energy catches that attack immediately.
    const flux = Math.max(spectral, this.hopFlux(frame));
    this.previous.set(this.raw);
    this.havePrevious = true;
    this.remember(this.raw);
    this.temporalMedian(this.medianTime);
    this.frequencyMedian(this.raw, this.percussive);
    this.applyMask();
    const peaks = this.collectPeaks(this.harmonic);
    this.updateTuning(peaks);
    const hpcp = foldHpcp(peaks, this.a4, false);
    if (flux >= ATTACK_ONSET_FLUX) this.attackAvg.reset();
    return {
      cens: this.fullCens.push(hpcp),
      attack: this.attackAvg.push(hpcp),
      bass: this.bassCens.push(foldHpcp(peaks, this.a4, true)),
      cents: Math.round(this.tuning * 100),
      a4: this.a4,
      flux,
    };
  }

  reset(): void {
    this.ring.fill(0);
    this.ringPos = 0;
    this.seen = 0;
    this.historyCount = 0;
    this.historyPos = 0;
    this.havePrevious = false;
    this.lastHop = 0;
    this.previous.fill(0);
    this.fullCens.reset();
    this.attackAvg.reset();
    this.bassCens.reset();
  }

  private hopFlux(frame: Float32Array): number {
    let sum = 0;
    for (let index = 0; index < frame.length; index += 1) {
      const sample = frame[index] ?? 0;
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / Math.max(1, frame.length));
    const previous = this.lastHop;
    this.lastHop = rms;
    if (!(previous > 0)) return 0;
    const rise = rms - previous;
    if (rise <= 0) return 0;
    return rise / Math.max(rms, 1e-8);
  }

  private append(frame: Float32Array): void {
    const ring = this.ring;
    const size = this.fftSize;
    let pos = this.ringPos;
    for (let index = 0; index < frame.length; index += 1) {
      const sample = frame[index] ?? 0;
      ring[pos] = Number.isFinite(sample) ? sample : 0;
      pos += 1;
      if (pos === size) pos = 0;
    }
    this.ringPos = pos;
    this.seen += frame.length;
  }

  private loadWindow(): void {
    const size = this.fftSize;
    const time = this.time;
    const ring = this.ring;
    const seen = this.seen;
    if (seen < size) {
      time.fill(0);
      const start = size - seen;
      for (let index = 0; index < seen; index += 1) time[start + index] = ring[index] ?? 0;
    } else {
      const pos = this.ringPos;
      let cursor = 0;
      for (let index = pos; index < size; index += 1) time[cursor++] = ring[index] ?? 0;
      for (let index = 0; index < pos; index += 1) time[cursor++] = ring[index] ?? 0;
    }
    const count = Math.min(seen, size);
    const offset = seen < size ? size - seen : 0;
    if (count > 0) {
      let mean = 0;
      for (let index = offset; index < size; index += 1) mean += time[index] ?? 0;
      mean /= count;
      for (let index = offset; index < size; index += 1) time[index] = (time[index] ?? 0) - mean;
    }
    const hann = this.hann;
    for (let index = 0; index < size; index += 1) time[index] = (time[index] ?? 0) * (hann[index] ?? 0);
  }

  private measure(target: Float32Array): void {
    const real = this.fftReal;
    const imag = this.fftImag;
    for (let bin = 0; bin < target.length; bin += 1) {
      const start = this.weightOffset[bin] ?? 0;
      const end = start + (this.weightLength[bin] ?? 0);
      let power = 0;
      for (let index = start; index < end; index += 1) {
        const fftBin = this.weightBin[index] ?? 0;
        const re = real[fftBin] ?? 0;
        const im = imag[fftBin] ?? 0;
        power += (re * re + im * im) * (this.weightValue[index] ?? 0);
      }
      target[bin] = power;
    }
  }

  private remember(source: Float32Array): void {
    this.history[this.historyPos]?.set(source);
    this.historyPos = (this.historyPos + 1) % HPSS_FRAMES;
    if (this.historyCount < HPSS_FRAMES) this.historyCount += 1;
  }

  private temporalMedian(target: Float32Array): void {
    const count = this.historyCount;
    const scratch = this.timeScratch;
    for (let bin = 0; bin < target.length; bin += 1) {
      for (let frame = 0; frame < count; frame += 1) scratch[frame] = this.history[frame]?.[bin] ?? 0;
      target[bin] = count > 0 ? medianOf(scratch, count) : 0;
    }
  }

  private frequencyMedian(source: Float32Array, target: Float32Array): void {
    const scratch = this.freqScratch;
    const bins = source.length;
    for (let bin = 0; bin < bins; bin += 1) {
      const start = Math.max(0, bin - FREQ_MEDIAN_RADIUS);
      const end = Math.min(bins - 1, bin + FREQ_MEDIAN_RADIUS);
      let count = 0;
      for (let index = start; index <= end; index += 1) {
        scratch[count] = source[index] ?? 0;
        count += 1;
      }
      target[bin] = medianOf(scratch, count);
    }
  }

  private applyMask(): void {
    const harmonic = this.medianTime;
    const percussive = this.percussive;
    const output = this.harmonic;
    for (let bin = 0; bin < output.length; bin += 1) {
      const tone = harmonic[bin] ?? 0;
      const hit = percussive[bin] ?? 0;
      const mask = (tone * tone) / (tone * tone + hit * hit + 1e-12);
      output[bin] = tone * mask;
    }
  }

  private collectPeaks(magnitude: Float32Array): Peak[] {
    let maxMag = 0;
    for (let bin = 0; bin < magnitude.length; bin += 1) maxMag = Math.max(maxMag, magnitude[bin] ?? 0);
    const floor = maxMag * PEAK_FLOOR;
    const peaks: Peak[] = [];
    if (floor <= 0) return peaks;
    for (let bin = 0; bin < magnitude.length; bin += 1) {
      const mag = magnitude[bin] ?? 0;
      if (mag < floor) continue;
      const left = bin > 0 ? (magnitude[bin - 1] ?? 0) : -1;
      const right = bin < magnitude.length - 1 ? (magnitude[bin + 1] ?? 0) : -1;
      if (mag < left || mag <= right) continue;
      peaks.push({ freq: peakFrequency(bin, magnitude), mag, series: 1.5 });
    }
    for (let index = 0; index < peaks.length; index += 1) {
      const peak = peaks[index];
      if (!peak) continue;
      for (let lowerIndex = 0; lowerIndex < index; lowerIndex += 1) {
        const lower = peaks[lowerIndex];
        if (!lower || lower.mag < peak.mag * 0.15) continue;
        const ratio = peak.freq / lower.freq;
        if (ratio > 3.08) continue;
        if (Math.abs(ratio - 2) <= 0.035) peak.series = Math.min(peak.series, 0.6);
        else if (Math.abs(ratio - 3) <= 0.045) peak.series = Math.min(peak.series, 0.25);
      }
    }
    return peaks;
  }

  private updateTuning(peaks: Peak[]): void {
    if (this.seen < this.fftSize) return;
    let maxMag = 0;
    for (const peak of peaks) maxMag = Math.max(maxMag, peak.mag);
    if (maxMag <= 0) return;
    let sin = 0;
    let cos = 0;
    for (const peak of peaks) {
      if (peak.series < 1 || peak.mag < maxMag * 0.35) continue;
      const midi = 12 * Math.log2(peak.freq / 440) + 69;
      if (!Number.isFinite(midi)) continue;
      const error = midi - Math.round(midi);
      const angle = error * 2 * Math.PI;
      sin += Math.sin(angle) * peak.mag;
      cos += Math.cos(angle) * peak.mag;
    }
    if (sin === 0 && cos === 0) return;
    const error = Math.atan2(sin, cos) / (2 * Math.PI);
    const clamped = Math.max(-0.5, Math.min(0.5, error));
    this.tuning = this.tuning * 0.92 + clamped * 0.08;
    this.a4 = 440 * 2 ** (this.tuning / 12);
  }
}

class Fft {
  private readonly size: number;
  private readonly reverse: Uint32Array;
  private readonly twiddleReal: Float32Array;
  private readonly twiddleImag: Float32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.size = size;
    this.reverse = bitReverse(size);
    this.twiddleReal = new Float32Array(size / 2);
    this.twiddleImag = new Float32Array(size / 2);
    for (let bin = 0; bin < size / 2; bin += 1) {
      const angle = (-2 * Math.PI * bin) / size;
      this.twiddleReal[bin] = Math.cos(angle);
      this.twiddleImag[bin] = Math.sin(angle);
    }
  }

  transform(real: Float32Array, imag: Float32Array): void {
    const size = this.size;
    const reverse = this.reverse;
    for (let index = 0; index < size; index += 1) {
      const swapped = reverse[index] ?? 0;
      if (swapped > index) {
        const realValue = real[index] ?? 0;
        const imagValue = imag[index] ?? 0;
        real[index] = real[swapped] ?? 0;
        imag[index] = imag[swapped] ?? 0;
        real[swapped] = realValue;
        imag[swapped] = imagValue;
      }
    }
    for (let length = 2; length <= size; length *= 2) {
      const half = length >>> 1;
      const step = size / length;
      for (let start = 0; start < size; start += length) {
        for (let bin = 0; bin < half; bin += 1) {
          const twiddle = bin * step;
          const wr = this.twiddleReal[twiddle] ?? 1;
          const wi = this.twiddleImag[twiddle] ?? 0;
          const even = start + bin;
          const odd = even + half;
          const oddReal = real[odd] ?? 0;
          const oddImag = imag[odd] ?? 0;
          const mixedReal = oddReal * wr - oddImag * wi;
          const mixedImag = oddReal * wi + oddImag * wr;
          const evenReal = real[even] ?? 0;
          const evenImag = imag[even] ?? 0;
          real[odd] = evenReal - mixedReal;
          imag[odd] = evenImag - mixedImag;
          real[even] = evenReal + mixedReal;
          imag[even] = evenImag + mixedImag;
        }
      }
    }
  }
}

/** Average the latest strum without CENS quantization, so root and fifth ratios survive. */
class AttackAverage {
  private readonly frames: number[][] = [];
  private readonly width: number;

  constructor(width: number) {
    this.width = width;
  }

  push(hpcp: number[]): number[] {
    this.frames.push(hpcp);
    if (this.frames.length > this.width) this.frames.shift();
    const mixed = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const frame of this.frames) {
      for (let pc = 0; pc < 12; pc += 1) mixed[pc] += frame[pc] ?? 0;
    }
    return l2normalize(mixed);
  }

  reset(): void {
    this.frames.length = 0;
  }
}

/** Quantize like Müller CENS, then average about 250 ms so one strum cannot flip the chord. */
class CensSmoother {
  private readonly frames: number[][] = [];
  private readonly width: number;

  constructor(width: number) {
    this.width = width;
  }

  push(hpcp: number[]): number[] {
    this.frames.push(quantizeChroma(suppressFloor(hpcp)));
    if (this.frames.length > this.width) this.frames.shift();
    const mixed = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const frame of this.frames) {
      for (let pc = 0; pc < 12; pc += 1) mixed[pc] += frame[pc] ?? 0;
    }
    return l2normalize(mixed);
  }

  reset(): void {
    this.frames.length = 0;
  }
}

function foldHpcp(peaks: Peak[], a4: number, bassOnly: boolean): number[] {
  const hpcp = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let maxMag = 0;
  for (const peak of peaks) {
    if (bassOnly && peak.freq > BASS_F_MAX) continue;
    if (peak.mag > maxMag) maxMag = peak.mag;
  }
  if (maxMag <= 0) return hpcp;
  for (const peak of peaks) {
    if (bassOnly && peak.freq > BASS_F_MAX) continue;
    const midi = 12 * Math.log2(peak.freq / a4) + 69;
    if (!Number.isFinite(midi)) continue;
    const pc = mod12(Math.round(midi));
    const compressed = Math.log(1 + LOG_COMPRESSION * (peak.mag / maxMag));
    hpcp[pc] += compressed * peak.series * registerWeight(peak.freq);
  }
  return hpcp;
}

function registerWeight(freq: number): number {
  if (freq <= 400) return 1.2;
  if (freq <= 900) return 1;
  return 0.7;
}

function peakFrequency(bin: number, magnitude: Float32Array): number {
  const center = CQT_FREQS[bin] ?? CQT_F_MIN;
  if (bin <= 0 || bin >= magnitude.length - 1) return center;
  const left = Math.log((magnitude[bin - 1] ?? 0) + 1e-12);
  const mid = Math.log((magnitude[bin] ?? 0) + 1e-12);
  const right = Math.log((magnitude[bin + 1] ?? 0) + 1e-12);
  const denom = left - 2 * mid + right;
  if (denom === 0) return center;
  let delta = (0.5 * (left - right)) / denom;
  if (!Number.isFinite(delta)) return center;
  if (delta > 0.5) delta = 0.5;
  if (delta < -0.5) delta = -0.5;
  return center * 2 ** (delta / CQT_BINS_PER_OCTAVE);
}

function buildWeights(sampleRate: number, fftSize: number): {
  offset: Uint32Array;
  length: Uint32Array;
  bin: Uint32Array;
  value: Float32Array;
} {
  const binHz = sampleRate / fftSize;
  const q = 1 / (2 ** (1 / CQT_BINS_PER_OCTAVE) - 1);
  const nyquist = fftSize / 2 - 1;
  const ranges: { bins: number[]; weights: number[] }[] = [];
  let total = 0;
  for (let bin = 0; bin < CQT_BIN_COUNT; bin += 1) {
    const freq = CQT_FREQS[bin] ?? CQT_F_MIN;
    const half = Math.max(freq / (2 * q), binHz);
    let start = Math.floor((freq - half) / binHz);
    let end = Math.ceil((freq + half) / binHz);
    if (start < 1) start = 1;
    if (end > nyquist) end = nyquist;
    if (end < start) {
      const nearest = Math.min(nyquist, Math.max(1, Math.round(freq / binHz)));
      start = nearest;
      end = nearest;
    }
    const bins: number[] = [];
    const weights: number[] = [];
    let sum = 0;
    for (let fftBin = start; fftBin <= end; fftBin += 1) {
      const weight = Math.max(0, 1 - Math.abs(fftBin * binHz - freq) / half);
      if (weight <= 0) continue;
      bins.push(fftBin);
      weights.push(weight);
      sum += weight;
    }
    if (sum <= 0) {
      const nearest = Math.min(nyquist, Math.max(1, Math.round(freq / binHz)));
      bins.push(nearest);
      weights.push(1);
      sum = 1;
    }
    for (let index = 0; index < weights.length; index += 1) weights[index] = (weights[index] ?? 0) / sum;
    ranges.push({ bins, weights });
    total += bins.length;
  }
  const offset = new Uint32Array(CQT_BIN_COUNT);
  const length = new Uint32Array(CQT_BIN_COUNT);
  const bin = new Uint32Array(total);
  const value = new Float32Array(total);
  let cursor = 0;
  for (let index = 0; index < CQT_BIN_COUNT; index += 1) {
    const range = ranges[index];
    offset[index] = cursor;
    length[index] = range?.bins.length ?? 0;
    for (let weightIndex = 0; weightIndex < (range?.bins.length ?? 0); weightIndex += 1) {
      bin[cursor] = range?.bins[weightIndex] ?? 0;
      value[cursor] = range?.weights[weightIndex] ?? 0;
      cursor += 1;
    }
  }
  return { offset, length, bin, value };
}

function chooseFftSize(sampleRate: number): number {
  const q = 1 / (2 ** (1 / CQT_BINS_PER_OCTAVE) - 1);
  const ideal = Math.ceil((q * sampleRate) / CQT_F_MIN);
  let size = 2048;
  while (size < ideal && size < 16384) size *= 2;
  return size;
}

function hannWindow(size: number): Float32Array {
  const window = new Float32Array(size);
  if (size <= 1) {
    if (size === 1) window[0] = 1;
    return window;
  }
  for (let index = 0; index < size; index += 1) {
    window[index] = 0.5 * (1 - Math.cos((2 * Math.PI * index) / (size - 1)));
  }
  return window;
}

function bitReverse(size: number): Uint32Array {
  const reverse = new Uint32Array(size);
  const bits = Math.round(Math.log2(size));
  for (let index = 0; index < size; index += 1) {
    let value = index;
    let reversed = 0;
    for (let bit = 0; bit < bits; bit += 1) {
      reversed = (reversed << 1) | (value & 1);
      value >>= 1;
    }
    reverse[index] = reversed;
  }
  return reverse;
}

function medianOf(values: Float32Array, count: number): number {
  for (let index = 1; index < count; index += 1) {
    const value = values[index] ?? 0;
    let cursor = index - 1;
    while (cursor >= 0 && (values[cursor] ?? 0) > value) {
      values[cursor + 1] = values[cursor] ?? 0;
      cursor -= 1;
    }
    values[cursor + 1] = value;
  }
  const mid = count >> 1;
  if (count % 2 === 1) return values[mid] ?? 0;
  return ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2;
}

function positiveFlux(current: Float32Array, previous: Float32Array): number {
  let rise = 0;
  let total = 0;
  const length = Math.min(current.length, previous.length);
  for (let index = 0; index < length; index += 1) {
    const value = current[index] ?? 0;
    const delta = value - (previous[index] ?? 0);
    if (delta > 0) rise += delta;
    total += value;
  }
  if (total <= 1e-8) return 0;
  return rise / total;
}

function suppressFloor(hpcp: number[]): number[] {
  const noise = medianNumbers(hpcp);
  return hpcp.map((value) => Math.max(0, value - noise));
}

function medianNumbers(values: number[]): number {
  const sorted = values.slice().sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function quantizeChroma(hpcp: number[]): number[] {
  let sum = 0;
  for (const value of hpcp) sum += value;
  return hpcp.map((value) => {
    const energy = sum > 0 ? value / sum : 0;
    if (energy > 0.4) return 4;
    if (energy > 0.2) return 3;
    if (energy > 0.1) return 2;
    if (energy > 0.05) return 1;
    return 0;
  });
}

function l2normalize(values: number[]): number[] {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum);
  if (norm === 0) return values.map(() => 0);
  return values.map((value) => value / norm);
}

function mod12(value: number): number {
  return ((value % 12) + 12) % 12;
}
