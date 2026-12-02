import { createModel, type KaldiRecognizer, type Model } from 'vosk-browser';

interface InitMessage {
  type: 'init';
  modelUrl: string;
  sampleRate: number;
}

interface GrammarMessage {
  type: 'grammar';
  phrases: string[];
}

interface AudioMessage {
  type: 'audio';
  samples: Float32Array;
  sampleRate: number;
}

interface ResetMessage {
  type: 'reset';
}

interface StopMessage {
  type: 'stop';
}

type Inbound = InitMessage | GrammarMessage | AudioMessage | ResetMessage | StopMessage;

const scope = self as typeof globalThis & {
  onmessage: ((event: MessageEvent<Inbound>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
};

let model: Model | null = null;
let recognizer: KaldiRecognizer | null = null;
let sampleRate = 16000;
let activeGrammar = '';
let queuedGrammar: string[] | null = null;

scope.onmessage = (event: MessageEvent<Inbound>) => {
  const message = event.data;
  if (message.type === 'init') {
    sampleRate = message.sampleRate;
    void load(message.modelUrl);
    return;
  }
  if (message.type === 'grammar') {
    queuedGrammar = message.phrases;
    if (model?.ready) setGrammar(message.phrases);
    return;
  }
  if (message.type === 'audio') {
    if (!recognizer || message.samples.length === 0) return;
    recognizer.acceptWaveformFloat(message.samples, message.sampleRate);
    return;
  }
  if (message.type === 'reset') {
    recognizer?.retrieveFinalResult();
    return;
  }
  model?.terminate();
  scope.close();
};

async function load(modelUrl: string): Promise<void> {
  try {
    model = await createModel(modelUrl);
    scope.postMessage({ type: 'ready' });
    setGrammar(queuedGrammar ?? ['[unk]']);
  } catch {
    scope.postMessage({ type: 'error', message: 'The offline lyric model could not be loaded.' });
  }
}

/** vosk-browser only accepts a grammar when the recognizer is created, so a new list rebuilds it. */
function setGrammar(phrases: string[]): void {
  if (!model?.ready) return;
  const list = phrases.includes('[unk]') ? phrases : ['[unk]', ...phrases];
  const grammar = JSON.stringify(list);
  if (grammar === activeGrammar && recognizer) return;
  activeGrammar = grammar;
  recognizer?.retrieveFinalResult();
  recognizer?.remove();
  const next = new model.KaldiRecognizer(sampleRate, grammar);
  next.on('partialresult', (message) => {
    if (message.event !== 'partialresult') return;
    const text = message.result.partial.trim();
    if (text) scope.postMessage({ type: 'partial', text });
  });
  next.on('result', (message) => {
    if (message.event !== 'result') return;
    const text = message.result.text.trim();
    if (text) scope.postMessage({ type: 'final', text });
  });
  next.on('error', (message) => {
    if (message.event !== 'error') return;
    scope.postMessage({ type: 'error', message: message.error });
  });
  recognizer = next;
}
