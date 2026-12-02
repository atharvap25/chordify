declare module 'vosk-browser' {
  export interface Model {
    readonly ready: boolean;
    terminate(): void;
    readonly KaldiRecognizer: new (sampleRate: number, grammar?: string) => KaldiRecognizer;
  }

  export interface KaldiRecognizer {
    acceptWaveformFloat(buffer: Float32Array, sampleRate: number): void;
    retrieveFinalResult(): void;
    remove(): void;
    on(event: 'partialresult' | 'result' | 'error', listener: (message: RecognizerMessage) => void): void;
  }

  export interface RecognizerMessage {
    event: 'partialresult' | 'result' | 'error';
    result: { partial: string; text: string };
    error: string;
  }

  export function createModel(modelUrl: string, logLevel?: number): Promise<Model>;
}
