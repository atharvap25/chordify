import workletSource from './pcmCapture.worklet.js?raw';

export const MUSIC_HOP = 2048;
export const MUSIC_RATE = 48000;
export const SPEECH_RATE = 16000;

export type MicBlock = 'insecure' | 'denied' | 'missing' | 'failed';

export interface PcmFrame {
  /** Raw hop at the capture rate, normally 48 kHz. */
  music: Float32Array;
  /** The same hop, box-filtered down to 16 kHz. */
  speech: Float32Array;
  sampleRate: number;
  speechRate: number;
  rms: number;
}

export interface EngineStatus {
  listening: boolean;
  block: MicBlock | null;
  sampleRate: number;
}

interface PcmPacket {
  music: Float32Array;
  speech: Float32Array;
  sampleRate: number;
  speechRate: number;
  rms: number;
  capturedAt: number;
}

type PcmListener = (frame: PcmFrame) => void;

export function canOpenMicrophone(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}

export function currentMicBlock(): MicBlock | null {
  if (typeof window === 'undefined') return null;
  return canOpenMicrophone() ? null : 'insecure';
}

/** One raw capture. Voice processing stays off so guitar harmonics are not flattened. */
export function rawMicConstraints(sampleRate = MUSIC_RATE): MediaTrackConstraints {
  return {
    channelCount: 1,
    sampleRate,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    voiceIsolation: false,
  } as MediaTrackConstraints;
}

export class AudioEngine {
  onStatus: ((status: EngineStatus) => void) | null = null;
  /** Fired once when a new microphone stream is attached, not when a live one is resumed. */
  onCapture: (() => void) | null = null;

  private listeners = new Set<PcmListener>();
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private mute: GainNode | null = null;
  private workletReady: Promise<void> | null = null;
  private workletContext: AudioContext | null = null;
  private pending: Promise<void> | null = null;
  private wantCapture = false;
  private listening = false;
  private block: MicBlock | null = null;
  private disposed = false;
  private bound = false;
  private era = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('pointerdown', this.onGesture, true);
    window.addEventListener('touchend', this.onGesture, true);
    window.addEventListener('keydown', this.onGesture, true);
    this.bound = true;
  }

  get isListening(): boolean {
    return this.listening;
  }

  get sampleRate(): number {
    return this.context?.sampleRate ?? 0;
  }

  subscribe(listener: PcmListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  prepareFromGesture(): void {
    if (this.disposed || !canOpenMicrophone()) return;
    const context = this.ensureContext();
    void context.resume();
  }

  resumeFromGesture(): void {
    if (!this.wantCapture) return;
    const context = this.context;
    if (!context || context.state !== 'suspended') return;
    void context.resume();
  }

  start(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pending) return this.pending;
    const pending = this.open().finally(() => {
      if (this.pending === pending) this.pending = null;
    });
    this.pending = pending;
    return pending;
  }

  pause(): void {
    if (!this.listening) return;
    this.wantCapture = false;
    this.listening = false;
    void this.context?.suspend();
    this.emitStatus();
  }

  release(): void {
    this.era += 1;
    this.wantCapture = false;
    this.listening = false;
    this.detachGraph();
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach((track) => track.stop());
    const context = this.context;
    this.context = null;
    this.workletReady = null;
    this.workletContext = null;
    if (context && context.state !== 'closed') void context.close();
    this.emitStatus();
  }

  /** Re-apply the raw constraints after another client, such as speech recognition, touches the mic. */
  async reinforceRawInput(): Promise<void> {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    await lockRawTrack(track);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.onStatus = null;
    this.onCapture = null;
    this.release();
    if (!this.bound || typeof window === 'undefined') return;
    this.bound = false;
    window.removeEventListener('pointerdown', this.onGesture, true);
    window.removeEventListener('touchend', this.onGesture, true);
    window.removeEventListener('keydown', this.onGesture, true);
  }

  private onGesture = (): void => {
    this.resumeFromGesture();
  };

  private async open(): Promise<void> {
    if (!canOpenMicrophone()) {
      this.fail('insecure');
      return;
    }
    this.wantCapture = true;
    const context = this.ensureContext();
    const era = this.era;
    const resumed = context.resume();
    const live = this.stream?.getTracks().some((track) => track.readyState === 'live') ?? false;
    if (live && this.worklet) {
      try {
        await resumed;
      } catch {
        if (this.era === era) this.fail('failed');
        return;
      }
      if (this.disposed || this.era !== era) return;
      this.block = null;
      this.listening = true;
      this.emitStatus();
      return;
    }

    let stream: MediaStream | null = null;
    try {
      await this.ensureWorklet(context);
      stream = await captureRawStream();
      await resumed;
      if (this.disposed || this.era !== era || this.context !== context) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      await lockRawTrack(stream.getAudioTracks()[0]);
      if (this.disposed || this.era !== era || this.context !== context) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.attachGraph(context, stream);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (this.era === era) await this.abandonContext(context);
      if (this.era === era && !this.disposed) this.fail(blockFromError(error));
      return;
    }

    this.stream = stream;
    this.listening = true;
    this.block = null;
    this.onCapture?.();
    this.emitStatus();
  }

  private ensureContext(): AudioContext {
    if (this.context && this.context.state !== 'closed') return this.context;
    this.context = createMusicContext();
    this.workletReady = null;
    this.workletContext = null;
    return this.context;
  }

  private async ensureWorklet(context: AudioContext): Promise<void> {
    if (this.workletContext === context && this.workletReady) {
      await this.workletReady;
      return;
    }
    const url = URL.createObjectURL(new Blob([workletSource], { type: 'text/javascript' }));
    const ready = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    this.workletContext = context;
    this.workletReady = ready;
    try {
      await ready;
    } catch (error) {
      if (this.workletContext === context) {
        this.workletReady = null;
        this.workletContext = null;
      }
      throw error;
    }
  }

  private attachGraph(context: AudioContext, stream: MediaStream): void {
    this.detachGraph();
    const source = context.createMediaStreamSource(stream);
    try {
      source.channelCount = 1;
      source.channelCountMode = 'explicit';
    } catch {
      // Some devices lock the channel count to the hardware track.
    }
    const worklet = new AudioWorkletNode(context, 'chordify-pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { hop: MUSIC_HOP, speechRate: SPEECH_RATE },
    });
    worklet.port.onmessage = (event: MessageEvent<PcmPacket>) => {
      this.dispatch(event.data);
    };
    // Chrome only pulls an AudioWorklet that reaches the destination. The gain stays at 0
    // so the mic is never monitored and the guitar does not feed back.
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(worklet);
    worklet.connect(mute);
    mute.connect(context.destination);
    this.source = source;
    this.worklet = worklet;
    this.mute = mute;
  }

  private dispatch(packet: PcmPacket): void {
    if (!this.listening || !this.context) return;
    if (!(packet?.music instanceof Float32Array) || !(packet.speech instanceof Float32Array)) return;
    const age = this.context.currentTime - packet.capturedAt;
    if (Number.isFinite(packet.capturedAt) && age > 0.15) return;
    const frame: PcmFrame = {
      music: packet.music,
      speech: packet.speech,
      sampleRate: packet.sampleRate,
      speechRate: packet.speechRate,
      rms: Number.isFinite(packet.rms) ? packet.rms : 0,
    };
    for (const listener of [...this.listeners]) listener(frame);
  }

  private detachGraph(): void {
    const worklet = this.worklet;
    const source = this.source;
    const mute = this.mute;
    this.worklet = null;
    this.source = null;
    this.mute = null;
    if (worklet) {
      worklet.port.onmessage = null;
      try {
        worklet.port.close();
      } catch {
        // The port is already closed when the context has gone away.
      }
      try {
        worklet.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    try {
      source?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      mute?.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  private async abandonContext(context: AudioContext): Promise<void> {
    this.detachGraph();
    this.workletReady = null;
    this.workletContext = null;
    if (context.state !== 'closed') {
      try {
        await context.close();
      } catch {
        // Already closing.
      }
    }
    if (this.context === context) this.context = null;
  }

  private fail(block: MicBlock): void {
    this.wantCapture = false;
    this.listening = false;
    this.block = block;
    this.emitStatus();
  }

  private emitStatus(): void {
    if (this.disposed) return;
    this.onStatus?.({
      listening: this.listening,
      block: this.block,
      sampleRate: this.context?.sampleRate ?? 0,
    });
  }
}

function createMusicContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: MUSIC_RATE, latencyHint: 'interactive' });
  } catch {
    return new AudioContext();
  }
}

async function captureRawStream(): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { audio: rawMicConstraints(), video: false },
    {
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    },
  ];
  let last: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      last = error;
      if (!isRetriableConstraint(error)) throw error;
    }
  }
  throw last;
}

async function lockRawTrack(track: MediaStreamTrack | undefined): Promise<void> {
  if (!track) return;
  try {
    track.contentHint = 'music';
  } catch {
    // Older engines have no content hint.
  }
  const attempts: MediaTrackConstraints[] = [
    rawMicConstraints(),
    { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  ];
  for (const constraints of attempts) {
    try {
      await track.applyConstraints(constraints);
      return;
    } catch {
      // This device rejects sampleRate or voiceIsolation. Try the smaller set.
    }
  }
}

function isRetriableConstraint(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return error instanceof DOMException && error.name === 'OverconstrainedError';
}

function blockFromError(error: unknown): MicBlock {
  if (!canOpenMicrophone()) return 'insecure';
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return 'denied';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') return 'missing';
  return 'failed';
}
