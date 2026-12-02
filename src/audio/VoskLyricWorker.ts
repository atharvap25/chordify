export const VOSK_MODEL_URL = `${import.meta.env?.BASE_URL ?? '/'}models/vosk-model-small-en-us-0.15.tar.gz`;

interface ReadyEvent {
  type: 'ready';
}

interface TextEvent {
  type: 'partial' | 'final';
  text: string;
}

interface ErrorEventMessage {
  type: 'error';
  message: string;
}

type WorkerEvent = ReadyEvent | TextEvent | ErrorEventMessage;

/**
 * Feeds the shared 16 kHz PCM stream to a Vosk recognizer running in a worker.
 * `setGrammar` limits decoding to the lyric phrases around the current line.
 */
export class VoskLyricWorker {
  onPartial: ((text: string) => void) | null = null;
  onFinal: ((text: string) => void) | null = null;
  onReady: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;

  private worker: Worker | null = null;
  private ready = false;
  private grammar: string[] = ['[unk]'];

  get isReady(): boolean {
    return this.ready;
  }

  start(modelUrl = VOSK_MODEL_URL): void {
    if (this.worker) return;
    const worker = new Worker(new URL('./voskLyric.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerEvent>) => this.onMessage(event.data);
    worker.onerror = () => {
      this.ready = false;
      this.onError?.('The lyric recognizer stopped.');
    };
    this.worker = worker;
    worker.postMessage({ type: 'init', modelUrl, sampleRate: 16000 });
    if (this.grammar.length > 1) worker.postMessage({ type: 'grammar', phrases: this.grammar });
  }

  setGrammar(phrases: string[]): void {
    const next = phrases.includes('[unk]') ? phrases : ['[unk]', ...phrases];
    this.grammar = next;
    this.worker?.postMessage({ type: 'grammar', phrases: next });
  }

  accept(samples: Float32Array, sampleRate: number): void {
    if (!this.ready || !this.worker || samples.length === 0) return;
    const copy = new Float32Array(samples);
    this.worker.postMessage({ type: 'audio', samples: copy, sampleRate }, [copy.buffer]);
  }

  stop(): void {
    this.worker?.postMessage({ type: 'reset' });
  }

  dispose(): void {
    this.ready = false;
    this.worker?.postMessage({ type: 'stop' });
    this.worker?.terminate();
    this.worker = null;
  }

  private onMessage(event: WorkerEvent): void {
    if (event.type === 'ready') {
      this.ready = true;
      this.onReady?.();
      return;
    }
    if (event.type === 'partial') {
      this.onPartial?.(event.text);
      return;
    }
    if (event.type === 'final') {
      this.onFinal?.(event.text);
      return;
    }
    if (event.type === 'error') this.onError?.(event.message);
  }
}
