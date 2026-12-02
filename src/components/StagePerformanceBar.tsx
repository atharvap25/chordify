import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Mic, Pause, SlidersHorizontal } from 'lucide-react';
import { ChordFollower, currentMicBlock, type FollowerFrame, type MicBlock } from '../audio/ChordFollower';
import { LyricFollower, speechRecognitionAvailable, type LyricAnchor } from '../audio/LyricFollower';
import { StageControls } from './StageControls';
import { Button, StepControl, cn } from './ui';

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
  capo,
  chartCapo,
  onCapo,
  fontSize,
  onChangeFont,
  sensitivity,
  onSensitivity,
  scrollOffset,
  onScrollOffset,
  anchors,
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
  capo: number;
  chartCapo: number;
  onCapo: (next: number) => void;
  fontSize: number;
  onChangeFont: (next: number) => void;
  sensitivity: number;
  onSensitivity: (value: number) => void;
  scrollOffset: number;
  onScrollOffset: (value: number) => void;
  anchors: LyricAnchor[];
}) {
  const followerRef = useRef<ChordFollower | null>(null);
  const lyricRef = useRef<LyricFollower | null>(null);
  const heardChordRef = useRef<HTMLSpanElement>(null);
  const heardWordRef = useRef<HTMLSpanElement>(null);
  const onIndexRef = useRef(onIndex);
  const onStepRef = useRef(onStep);
  const onCapoRef = useRef(onCapo);
  const onTransposeRef = useRef(onTranspose);
  const capoRef = useRef(capo);
  const paintRef = useRef<(frame: FollowerFrame) => void>(() => {});
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  const meterRef = useRef<HTMLSpanElement>(null);
  const meterLabel = useRef<HTMLSpanElement>(null);
  const gateLabel = useRef<HTMLSpanElement>(null);
  const [listening, setListening] = useState(false);
  const [block, setBlock] = useState<MicBlock | null>(currentMicBlock);
  const [more, setMore] = useState(false);
  const [lyricOn, setLyricOn] = useState(readLyricAssist);
  const [speechOk, setSpeechOk] = useState(speechRecognitionAvailable);
  const lyricOnRef = useRef(lyricOn);
  const anchorsRef = useRef(anchors);
  const heard = listenChords ?? chords;
  const atStart = chords.length === 0 || index <= 0;
  const atEnd = chords.length === 0 || index >= chords.length - 1;
  const current = chords[index] ?? '—';
  const upcoming = chords[index + 1] ?? 'End';

  onIndexRef.current = onIndex;
  onStepRef.current = onStep;
  onCapoRef.current = onCapo;
  onTransposeRef.current = onTranspose;
  capoRef.current = capo;
  lyricOnRef.current = lyricOn;
  anchorsRef.current = anchors;
  paintRef.current = paintFrame;

  useEffect(() => {
    const follower = new ChordFollower();
    const lyric = new LyricFollower();
    followerRef.current = follower;
    lyricRef.current = lyric;
    lyric.setLyrics(anchorsRef.current);
    lyric.onMatch = (hit) => {
      if (!lyricOnRef.current) return;
      follower.noteLyric(hit);
    };
    lyric.onWord = (word) => {
      if (heardWordRef.current) heardWordRef.current.textContent = word;
    };
    lyric.onStatus = (status) => setSpeechOk(status.supported);
    follower.onFrame = (frame) => paintRef.current(frame);
    follower.onAdvance = (next) => onIndexRef.current(next);
    follower.onStatus = (status) => {
      setListening(status.listening);
      setBlock(status.block);
      if (!status.listening) lyric.stop();
    };
    return () => {
      lyric.dispose();
      lyricRef.current = null;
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
    lyricRef.current?.setLyrics(anchors);
    lyricRef.current?.setIndex(index);
  }, [anchors, heard, index, sensitivity]);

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
      } else if (event.key === '[') {
        event.preventDefault();
        onCapoRef.current(Math.max(0, capoRef.current - 1));
      } else if (event.key === ']') {
        event.preventDefault();
        onCapoRef.current(Math.min(11, capoRef.current + 1));
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        onTransposeRef.current(-1);
      } else if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        onTransposeRef.current(1);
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
    if (heardChordRef.current) heardChordRef.current.textContent = frame.hearingNext ? (chords[index + 1] ?? '—') : (chords[index] ?? '—');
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
    if (listening) {
      follower.pause();
      lyricRef.current?.stop();
      return;
    }
    void follower.start().then(() => {
      if (lyricOnRef.current) lyricRef.current?.start();
    });
  }

  function toggleLyrics() {
    const enabled = !lyricOn;
    setLyricOn(enabled);
    writeLyricAssist(enabled);
    if (!listening) return;
    if (enabled) lyricRef.current?.start();
    else {
      lyricRef.current?.stop();
      followerRef.current?.noteLyric(null);
      if (heardWordRef.current) heardWordRef.current.textContent = '—';
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate font-mono text-[11px] text-muted">
          Heard <span ref={heardChordRef} className="text-lyric">{current}</span>
          <span className="text-faint"> · </span>
          <span ref={heardWordRef}>—</span>
        </p>
        <button
          type="button"
          aria-pressed={lyricOn && speechOk}
          disabled={!speechOk}
          onClick={toggleLyrics}
          className={cn(
            'shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
            lyricOn && speechOk ? 'border-live text-live' : 'border-line text-muted',
          )}
        >
          {speechOk ? 'Lyric assist' : 'Chord only'}
        </button>
      </div>
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            aria-pressed={listening}
            onPointerDown={prime}
            onClick={listen}
            className={cn('h-10 min-w-0 flex-1 px-3 lg:max-w-56', listening && 'border-live text-live')}
          >
            {listening ? <Pause className="size-4 text-live" /> : <Mic className="size-4" />}
            <span className="truncate">{listening ? 'Pause' : 'Listen'}</span>
            <span ref={gateLabel} className="font-mono text-[10px] tracking-wide text-muted uppercase">
              {listening ? 'Quiet' : 'Off'}
            </span>
          </Button>
          <Button size="icon" className="size-10 lg:hidden" aria-label="Previous chord" disabled={atStart} onClick={() => onStep(-1)}>
            <ChevronLeft className="size-4" />
          </Button>
          <p className="min-w-0 flex-1 truncate text-center font-mono text-sm text-mark lg:flex-none">
            {current}
            <span className="text-muted"> → </span>
            {upcoming}
          </p>
          <Button size="icon" className="size-10 lg:hidden" aria-label="Next chord" disabled={atEnd} onClick={() => onStep(1)}>
            <ChevronRight className="size-4" />
          </Button>
          <div className="hidden items-center gap-1 lg:flex">
            <Button size="icon" className="size-10" aria-label="Previous chord" disabled={atStart} onClick={() => onStep(-1)}>
              <ChevronLeft className="size-4" />
            </Button>
            <Button size="icon" className="size-10" aria-label="Next chord" disabled={atEnd} onClick={() => onStep(1)}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          <StepControl
            label="Capo"
            value={String(capo)}
            decreaseLabel="Capo down one fret"
            increaseLabel="Capo up one fret"
            decreaseDisabled={capo <= 0}
            increaseDisabled={capo >= 11}
            onDecrease={() => onCapo(capo - 1)}
            onIncrease={() => onCapo(capo + 1)}
            onValueClick={capo === chartCapo ? undefined : () => onCapo(chartCapo)}
            valueLabel={capo === chartCapo ? `Capo ${capo}` : `Capo ${capo}. Chart capo is ${chartCapo}. Tap to reset.`}
          />
          <StepControl
            label="Key"
            value={soundingKey}
            decreaseLabel="Transpose down a semitone"
            increaseLabel="Transpose up a semitone"
            decreaseDisabled={semitones <= -6}
            increaseDisabled={semitones >= 6}
            onDecrease={() => onTranspose(-1)}
            onIncrease={() => onTranspose(1)}
            onValueClick={semitones === 0 ? undefined : () => onTranspose(-semitones)}
            valueLabel={semitones === 0 ? `Key ${soundingKey}` : `Key ${soundingKey}. Tap to use the chart key.`}
          />
          <StageControls fontSize={fontSize} onChangeFont={onChangeFont} />
          <Button
            size="icon"
            className={cn('size-10', more && 'border-mark text-mark')}
            aria-expanded={more}
            aria-label="Sound and scroll settings"
            onClick={() => setMore((open) => !open)}
          >
            <SlidersHorizontal className="size-4" />
          </Button>
        </div>
      </div>

      <div
        className="h-1 overflow-hidden rounded-full bg-line"
        role="meter"
        aria-label="Chord match confidence"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
      >
        <span ref={meterRef} className="block h-full w-0 rounded-full bg-mark" />
      </div>
      <span ref={meterLabel} className="sr-only">
        0%
      </span>

      <MicBanner block={block} onRetry={listen} onPrime={prime} />

      {more ? (
        <div className="grid gap-3 border-t border-line pt-2 sm:grid-cols-[1fr_1fr_auto]">
          <label className="block text-xs text-muted">
            <span className="flex items-center justify-between">
              Mic sensitivity
              <span className="font-mono text-lyric">{sensitivity}</span>
            </span>
            <input
              className="mt-2 w-full accent-[#F59E0B]"
              type="range"
              min={0}
              max={100}
              value={sensitivity}
              aria-label="Mic sensitivity"
              onChange={(event) => onSensitivity(Number(event.target.value))}
            />
          </label>
          <label className="block text-xs text-muted">
            <span className="flex items-center justify-between">
              Scroll position
              <span className="font-mono text-lyric">{scrollOffset}%</span>
            </span>
            <input
              className="mt-2 w-full accent-[#F59E0B]"
              type="range"
              min={15}
              max={60}
              value={scrollOffset}
              aria-label="Scroll position"
              onChange={(event) => onScrollOffset(Number(event.target.value))}
            />
          </label>
          <div className="flex h-10 items-end gap-0.5 sm:w-36" aria-hidden="true">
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
        </div>
      ) : null}
    </div>
  );
}

function readLyricAssist(): boolean {
  try {
    return localStorage.getItem('chordify.lyricAssist') !== 'off';
  } catch {
    return true;
  }
}

function writeLyricAssist(enabled: boolean): void {
  try {
    localStorage.setItem('chordify.lyricAssist', enabled ? 'on' : 'off');
  } catch {
    // The toggle still applies for this visit when storage is blocked.
  }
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
