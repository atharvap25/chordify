import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Mic, Pause } from 'lucide-react';
import { ChordFollower, currentMicBlock, type FollowerFrame, type MicBlock } from '../audio/ChordFollower';
import { Button, cn } from './ui';

const PITCHES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function StagePerformanceBar({
  chords,
  listenChords,
  index,
  onIndex,
  onStep,
  semitones,
  onTranspose,
  soundingKey,
  sensitivity,
  onSensitivity,
  scrollOffset,
  onScrollOffset,
}: {
  chords: string[];
  /** Sounding chords for the microphone. Defaults to the shapes on screen. */
  listenChords?: string[];
  index: number;
  onIndex: (index: number) => void;
  onStep: (delta: number) => void;
  semitones: number;
  onTranspose: (delta: number) => void;
  soundingKey: string;
  sensitivity: number;
  onSensitivity: (value: number) => void;
  scrollOffset: number;
  onScrollOffset: (value: number) => void;
}) {
  const followerRef = useRef<ChordFollower | null>(null);
  const onIndexRef = useRef(onIndex);
  const onStepRef = useRef(onStep);
  const paintRef = useRef<(frame: FollowerFrame) => void>(() => {});
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  const meterRef = useRef<HTMLSpanElement>(null);
  const meterLabel = useRef<HTMLSpanElement>(null);
  const gateLabel = useRef<HTMLSpanElement>(null);
  const [listening, setListening] = useState(false);
  const [block, setBlock] = useState<MicBlock | null>(currentMicBlock);
  const heard = listenChords ?? chords;
  const atStart = chords.length === 0 || index <= 0;
  const atEnd = chords.length === 0 || index >= chords.length - 1;
  const current = chords[index] ?? '—';
  const upcoming = chords[index + 1] ?? 'End';

  onIndexRef.current = onIndex;
  onStepRef.current = onStep;
  paintRef.current = paintFrame;

  useEffect(() => {
    const follower = new ChordFollower();
    followerRef.current = follower;
    follower.onFrame = (frame) => paintRef.current(frame);
    follower.onAdvance = (next) => onIndexRef.current(next);
    follower.onStatus = (status) => {
      setListening(status.listening);
      setBlock(status.block);
    };
    return () => {
      follower.dispose();
      followerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const follower = followerRef.current;
    if (!follower) return;
    follower.setChords(heard);
    follower.setSensitivity(sensitivity / 100);
    follower.setIndex(index);
  }, [heard, index, sensitivity]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
      }
      if (event.key === ' ' || event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        onStepRef.current(1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        onStepRef.current(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function paintFrame(frame: FollowerFrame) {
    let peak = 0;
    for (const value of frame.chroma) peak = Math.max(peak, value);
    bars.current.forEach((bar, barIndex) => {
      if (!bar) return;
      const amount = peak > 0 ? (frame.chroma[barIndex] ?? 0) / peak : 0;
      bar.style.height = `${Math.max(8, Math.round(amount * 100))}%`;
      bar.style.opacity = frame.gated ? '0.35' : '1';
    });
    const percent = Math.round(Math.max(0, Math.min(1, frame.confidence)) * 100);
    if (meterRef.current) meterRef.current.style.width = `${percent}%`;
    if (meterLabel.current) meterLabel.current.textContent = `${percent}%`;
    meterRef.current?.parentElement?.setAttribute('aria-valuenow', String(percent));
    if (gateLabel.current) gateLabel.current.textContent = frame.gated ? 'Quiet' : 'Hearing';
  }

  function prime() {
    followerRef.current?.prepareFromGesture();
  }

  function listen() {
    const follower = followerRef.current;
    if (!follower) return;
    follower.prepareFromGesture();
    if (listening) follower.pause();
    else void follower.start();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <Button
          aria-pressed={listening}
          onPointerDown={prime}
          onClick={listen}
          className={cn('min-w-0 flex-1 px-3', listening && 'border-live text-live')}
        >
          {listening ? <Pause className="size-4 text-live" /> : <Mic className="size-4" />}
          <span className="truncate">{listening ? 'Pause Listening' : 'Start Listening'}</span>
        </Button>
        <div className="w-36 shrink-0">
          <div className="flex items-end justify-between gap-1">
            <p className="font-mono text-[10px] tracking-wide text-muted uppercase">
              <span ref={gateLabel}>{listening ? 'Quiet' : 'Mic off'}</span>
            </p>
            <span ref={meterLabel} className="font-mono text-[10px] text-mark">
              0%
            </span>
          </div>
          <div className="mt-1 flex h-8 items-end gap-0.5" aria-hidden="true">
            {PITCHES.map((pitch, pitchIndex) => (
              <span
                key={pitch}
                title={pitch}
                ref={(node) => {
                  bars.current[pitchIndex] = node;
                }}
                className="w-full rounded-sm bg-live"
                style={{ height: '8%' }}
              />
            ))}
          </div>
          <div
            className="mt-1 h-1.5 overflow-hidden rounded-full bg-line"
            role="meter"
            aria-label="Chord match confidence"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
          >
            <span ref={meterRef} className="block h-full w-0 rounded-full bg-mark" />
          </div>
        </div>
      </div>
      <MicBanner block={block} onRetry={listen} onPrime={prime} />

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          <span className="flex items-center justify-between">
            Mic Sensitivity
            <span className="font-mono text-lyric">{sensitivity}</span>
          </span>
          <input
            className="mt-2 w-full accent-[#F59E0B]"
            type="range"
            min={0}
            max={100}
            value={sensitivity}
            aria-label="Mic Sensitivity"
            onChange={(event) => onSensitivity(Number(event.target.value))}
          />
        </label>
        <label className="block text-xs text-muted">
          <span className="flex items-center justify-between">
            Auto-Scroll Offset
            <span className="font-mono text-lyric">{scrollOffset}%</span>
          </span>
          <input
            className="mt-2 w-full accent-[#F59E0B]"
            type="range"
            min={15}
            max={60}
            value={scrollOffset}
            aria-label="Auto-Scroll Offset"
            onChange={(event) => onScrollOffset(Number(event.target.value))}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button aria-label="Previous chord" disabled={atStart} onClick={() => onStep(-1)}>
          <ChevronLeft className="size-4" />
          Prev
        </Button>
        <p className="min-w-0 flex-1 truncate text-center font-mono text-sm text-mark">
          {current}
          <span className="text-muted"> → </span>
          {upcoming}
        </p>
        <Button aria-label="Next chord" disabled={atEnd} onClick={() => onStep(1)}>
          Next
          <ChevronRight className="size-4" />
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Button aria-label="Transpose down a semitone" disabled={semitones <= -6} onClick={() => onTranspose(-1)}>
            −
          </Button>
          <span className="min-w-10 text-center font-mono text-sm text-mark">{soundingKey}</span>
          <Button aria-label="Transpose up a semitone" disabled={semitones >= 6} onClick={() => onTranspose(1)}>
            +
          </Button>
        </div>
      </div>
    </div>
  );
}

const BANNERS: Record<MicBlock, { title: string; body: string }> = {
  insecure: {
    title: 'Microphone needs HTTPS',
    body: 'This page was opened over plain HTTP, so the browser will not turn the microphone on. Open Chordify from its HTTPS address, then tap Try again.',
  },
  denied: {
    title: 'Microphone permission denied',
    body: 'Chordify cannot hear the guitar until microphone access is allowed. Enable it in the browser prompt or site settings, then tap Try again.',
  },
  missing: {
    title: 'No microphone found',
    body: 'Connect a microphone, or check that this device has one, then tap Try again.',
  },
  failed: {
    title: 'Microphone did not start',
    body: 'The microphone could not be opened. Tap Try again. If it keeps failing, reload the page and allow access when asked.',
  },
};

function MicBanner({
  block,
  onRetry,
  onPrime,
}: {
  block: MicBlock | null;
  onRetry: () => void;
  onPrime: () => void;
}) {
  if (!block) return null;
  const copy = BANNERS[block];
  return (
    <div role="alert" className="rounded-xl border border-line bg-surface px-3 py-3">
      <p className="font-semibold text-lyric">{copy.title}</p>
      <p className="mt-1 text-sm leading-5 text-muted">{copy.body}</p>
      <Button className="mt-3" variant="primary" onPointerDown={onPrime} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
