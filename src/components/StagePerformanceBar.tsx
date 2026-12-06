import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsDown, Mic, Pause, SlidersHorizontal } from 'lucide-react';
import { ChordFollower, currentMicBlock, levelsToCalibration, type FollowerFrame, type MicBlock } from '../audio/ChordFollower';
import { LyricFollower, lyricLineStarts, speechRecognitionAvailable, type LyricWord } from '../audio/LyricFollower';
import { REFERENCE_HOP_HZ, downloadReference, referenceFilename, type ReferenceFrame, type ReferenceTrace } from '../audio/referenceTrace';
import { loadReference, saveReference } from '../lib/db';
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
  autoScroll,
  onAutoScroll,
  lyrics,
  songId,
  songTitle,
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
  autoScroll: boolean;
  onAutoScroll: (next: boolean) => void;
  lyrics: LyricWord[];
  songId: string;
  songTitle: string;
}) {
  const followerRef = useRef<ChordFollower | null>(null);
  const lyricRef = useRef<LyricFollower | null>(null);
  const heardChordRef = useRef<HTMLSpanElement>(null);
  const centsRef = useRef<HTMLSpanElement>(null);
  const bpmRef = useRef<HTMLSpanElement>(null);
  const confRef = useRef<HTMLSpanElement>(null);
  const onIndexRef = useRef(onIndex);
  const indexRef = useRef(index);
  const onStepRef = useRef(onStep);
  const onCapoRef = useRef(onCapo);
  const onTransposeRef = useRef(onTranspose);
  const capoRef = useRef(capo);
  const paintRef = useRef<(frame: FollowerFrame) => void>(() => {});
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  const meterRef = useRef<HTMLSpanElement>(null);
  const meterLabel = useRef<HTMLSpanElement>(null);
  const gateLabel = useRef<HTMLSpanElement>(null);
  const [running, setRunning] = useState(false);
  const [block, setBlock] = useState<MicBlock | null>(currentMicBlock);
  const [more, setMore] = useState(false);
  const [mode, setMode] = useState<FollowMode>(readFollowMode);
  const [speechOk, setSpeechOk] = useState(speechRecognitionAvailable);
  const [transcript, setTranscript] = useState('');
  const [matchedWord, setMatchedWord] = useState('—');
  const [speechNote, setSpeechNote] = useState('');
  const [recording, setRecording] = useState(false);
  const [referenceLoaded, setReferenceLoaded] = useState(false);
  const [calPhase, setCalPhase] = useState<'idle' | 'quiet' | 'strum'>('idle');
  const modeRef = useRef(mode);
  const runningRef = useRef(running);
  const lyricsRef = useRef(lyrics);
  const calPhaseRef = useRef(calPhase);
  const quietSamples = useRef<number[]>([]);
  const strumSamples = useRef<number[]>([]);
  const calToken = useRef(0);
  const recordingRef = useRef(false);
  const recordFrames = useRef<ReferenceFrame[]>([]);
  const recordStarted = useRef(0);
  const lastRecordAt = useRef(0);
  const songIdRef = useRef(songId);
  const songTitleRef = useRef(songTitle);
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
  indexRef.current = index;
  modeRef.current = mode;
  runningRef.current = running;
  lyricsRef.current = lyrics;
  calPhaseRef.current = calPhase;
  songIdRef.current = songId;
  songTitleRef.current = songTitle;
  paintRef.current = paintFrame;

  useEffect(() => {
    const follower = new ChordFollower();
    const lyric = new LyricFollower();
    followerRef.current = follower;
    lyricRef.current = lyric;
    lyric.attach(follower.engine);
    const storedFloor = readNoiseFloor();
    if (storedFloor > 0) follower.setNoiseFloor(storedFloor);
    lyric.setLyrics(lyricsRef.current);
    lyric.onMatch = (hit) => {
      if (modeRef.current === 'chords') return;
      setMatchedWord(hit.word);
      follower.noteLyric(hit);
      follower.hearVocal(hit.at);
      if (modeRef.current !== 'lyrics') return;
      if (hit.chordIndex === indexRef.current) return;
      indexRef.current = hit.chordIndex;
      lyric.setIndex(hit.chordIndex);
      onIndexRef.current(hit.chordIndex);
    };
    lyric.onTranscript = (text) => {
      const recent = text.split(/\s+/).slice(-12).join(' ');
      setTranscript(recent);
      setSpeechNote('');
      follower.hearVocal();
    };
    lyric.onStatus = (status) => {
      setSpeechOk(status.supported);
      setSpeechNote(status.error ?? status.detail ?? '');
      if (modeRef.current === 'lyrics' && (status.listening || status.detail)) setRunning(true);
      if (modeRef.current === 'lyrics' && status.error) setRunning(false);
    };
    follower.onFrame = (frame) => {
      paintRef.current(frame);
      if (calPhaseRef.current === 'quiet') quietSamples.current.push(frame.rms);
      if (calPhaseRef.current === 'strum') strumSamples.current.push(frame.rms);
      if (!recordingRef.current) return;
      const now = performance.now();
      if (now - lastRecordAt.current < 1000 / REFERENCE_HOP_HZ) return;
      lastRecordAt.current = now;
      recordFrames.current.push({
        t: Math.round(now - recordStarted.current),
        cens: frame.chroma.slice(),
        vocal: frame.vocal,
        chordIndex: indexRef.current,
      });
    };
    follower.onAdvance = (next) => onIndexRef.current(next);
    follower.onStatus = (status) => {
      setBlock(status.block);
      if (modeRef.current !== 'lyrics') setRunning(status.listening);
    };
    return () => {
      calToken.current += 1;
      lyric.dispose();
      lyricRef.current = null;
      follower.dispose();
      followerRef.current = null;
    };
  }, []);

  useEffect(() => {
    recordingRef.current = false;
    setRecording(false);
    recordFrames.current = [];
    let cancelled = false;
    void loadReference(songId)
      .then((trace) => {
        if (cancelled) return;
        followerRef.current?.setReference(trace);
        setReferenceLoaded(Boolean(trace));
        if (trace) setSpeechNote('Rehearsal fingerprint loaded.');
      })
      .catch(() => {
        if (!cancelled) setSpeechNote('Could not load the rehearsal fingerprint.');
      });
    return () => {
      cancelled = true;
    };
  }, [songId]);

  useEffect(() => {
    const follower = followerRef.current;
    if (!follower) return;
    follower.setChords(heard);
    follower.setSensitivity(sensitivity / 100);
    follower.setIndex(index);
    lyricRef.current?.setLyrics(lyrics);
    lyricRef.current?.setIndex(index);
    follower.setLineStarts(lyricLineStarts(lyrics));
    follower.setVocalGate(mode !== 'chords');
  }, [heard, index, lyrics, mode, sensitivity]);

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
    if (centsRef.current) centsRef.current.textContent = `${frame.cents > 0 ? '+' : ''}${frame.cents}¢`;
    if (bpmRef.current) bpmRef.current.textContent = frame.bpm > 0 ? `${frame.bpm} bpm` : '— bpm';
    if (confRef.current) confRef.current.textContent = `${percent}%`;
    meterRef.current?.parentElement?.setAttribute('aria-valuenow', String(percent));
    if (gateLabel.current) gateLabel.current.textContent = frame.gated ? 'Quiet' : 'Hearing';
  }

  function prime() {
    followerRef.current?.prepareFromGesture();
  }

  function listen() {
    if (calPhaseRef.current !== 'idle') return;
    const follower = followerRef.current;
    const lyric = lyricRef.current;
    if (!follower || !lyric) return;
    if (running) {
      runningRef.current = false;
      setRunning(false);
      follower.pause();
      lyric.stop();
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setSpeechNote('');
    if (modeRef.current === 'lyrics') setBlock(null);
    applyEngines(modeRef.current);
  }

  function applyEngines(next: FollowMode) {
    const follower = followerRef.current;
    const lyric = lyricRef.current;
    if (!follower || !lyric) return;
    follower.prepareFromGesture();
    if (next === 'lyrics') {
      follower.setMatching(false);
      lyric.start();
      void follower.start();
      return;
    }
    follower.setMatching(true);
    if (next === 'chords') {
      lyric.stop();
      void follower.start();
      return;
    }
    void follower.start().then(() => {
      if (modeRef.current === 'both' && runningRef.current) {
        lyric.start();
        void follower.engine.reinforceRawInput();
      }
    });
  }

  async function calibrate() {
    const follower = followerRef.current;
    const lyric = lyricRef.current;
    if (!follower || !lyric || calPhaseRef.current !== 'idle') return;
    const token = calToken.current + 1;
    calToken.current = token;
    const alive = () => calToken.current === token;
    const mode = modeRef.current;
    const wasRunning = runningRef.current;
    if (mode !== 'chords') lyric.stop();
    follower.prepareFromGesture();
    follower.setMatching(false);
    runningRef.current = true;
    setRunning(true);
    setSpeechNote('');
    await follower.start();
    if (!alive()) return;
    if (!follower.isListening) {
      follower.setMatching(true);
      runningRef.current = false;
      setRunning(false);
      return;
    }
    quietSamples.current = [];
    setCalPhase('quiet');
    calPhaseRef.current = 'quiet';
    await wait(1400);
    if (!alive()) return;
    strumSamples.current = [];
    setCalPhase('strum');
    calPhaseRef.current = 'strum';
    await wait(2000);
    if (!alive()) return;
    const result = levelsToCalibration(quietSamples.current, strumSamples.current);
    setCalPhase('idle');
    calPhaseRef.current = 'idle';
    follower.setMatching(mode !== 'lyrics');
    if (!result) {
      setSpeechNote('Could not hear a chord above the room. Move closer and calibrate again.');
    } else {
      follower.setNoiseFloor(result.noiseFloor);
      writeNoiseFloor(result.noiseFloor);
      onSensitivity(Math.round(result.sensitivity * 100));
      setSpeechNote(`Calibrated for this room. Sensitivity ${Math.round(result.sensitivity * 100)}.`);
    }
    if (mode === 'lyrics') {
      if (wasRunning) lyric.start();
      else {
        follower.pause();
        runningRef.current = false;
        setRunning(false);
      }
      return;
    }
    if (mode === 'both') {
      lyric.start();
      void follower.engine.reinforceRawInput();
    }
  }

  function chooseMode(next: FollowMode) {
    if (calPhaseRef.current !== 'idle') return;
    setMode(next);
    modeRef.current = next;
    writeFollowMode(next);
    setTranscript('');
    setSpeechNote('');
    if (next === 'lyrics') setBlock(null);
    if (!runningRef.current) return;
    applyEngines(next);
  }

  async function toggleRecord() {
    if (calPhaseRef.current !== 'idle') return;
    if (recordingRef.current) {
      recordingRef.current = false;
      setRecording(false);
      const frames = recordFrames.current;
      recordFrames.current = [];
      if (frames.length < 5) {
        setSpeechNote('Recording was too short to save.');
        return;
      }
      const trace: ReferenceTrace = {
        app: 'chordify',
        kind: 'ref',
        version: 1,
        songId: songIdRef.current,
        hopHz: REFERENCE_HOP_HZ,
        frames,
      };
      try {
        await saveReference(trace);
      } catch {
        setSpeechNote('Could not save the rehearsal fingerprint.');
        return;
      }
      if (songIdRef.current !== trace.songId) return;
      followerRef.current?.setReference(trace);
      downloadReference(trace, referenceFilename(songTitleRef.current, trace.songId));
      setReferenceLoaded(true);
      setSpeechNote('Saved a rehearsal fingerprint for this song.');
      return;
    }
    if (!runningRef.current) listen();
    recordFrames.current = [];
    recordStarted.current = performance.now();
    lastRecordAt.current = 0;
    recordingRef.current = true;
    setRecording(true);
    setSpeechNote('Recording a rehearsal fingerprint…');
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {mode === 'lyrics' && calPhase === 'idle' ? (
          <span ref={heardChordRef} className="sr-only">
            {current}
          </span>
        ) : null}
        <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" aria-live="polite">
          {calPhase === 'quiet' ? (
            <span className="text-lyric">Stay quiet. Measuring the room…</span>
          ) : calPhase === 'strum' ? (
            <span className="text-lyric">Strum one chord and let it ring.</span>
          ) : (
            <>
              {mode !== 'lyrics' ? (
                <>
                  Heard <span ref={heardChordRef} className="text-lyric">{current}</span>
                  <span className="text-faint"> · </span>
                </>
              ) : null}
              <span className="text-lyric">
                <span ref={centsRef}>0¢</span>
                <span className="text-faint"> · </span>
                <span ref={bpmRef}>— bpm</span>
                <span className="text-faint"> · </span>
                <span>{matchedWord}</span>
                <span className="text-faint"> · </span>
                <span ref={confRef}>0%</span>
                <span className="sr-only">{transcript}</span>
              </span>
            </>
          )}
        </p>
        <span
          className={cn('size-2 shrink-0 rounded-full bg-faint', running && 'animate-pulse bg-live')}
          aria-hidden="true"
        />
      </div>
      {speechNote ? <p className="text-[11px] leading-4 text-mark">{speechNote}</p> : null}

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            aria-pressed={running}
            onPointerDown={prime}
            onClick={listen}
            className={cn('h-11 min-w-0 flex-1 px-3 lg:max-w-56', running && 'border-live text-live')}
          >
            {running ? <Pause className="size-4 text-live" /> : <Mic className="size-4" />}
            <span className="truncate">{running ? 'Pause' : 'Listen'}</span>
            <span ref={gateLabel} className="font-mono text-[10px] tracking-wide text-muted uppercase">
              {mode === 'lyrics' ? (running ? 'Words' : 'Off') : running ? 'Quiet' : 'Off'}
            </span>
          </Button>
          <Button size="icon" aria-label="Previous chord" disabled={atStart} onClick={() => onStep(-1)}>
            <ChevronLeft className="size-4" />
          </Button>
          <p className="min-w-0 flex-1 truncate text-center font-mono text-sm text-mark lg:flex-none">
            {current}
            <span className="text-muted"> → </span>
            {upcoming}
          </p>
          <Button size="icon" aria-label="Next chord" disabled={atEnd} onClick={() => onStep(1)}>
            <ChevronRight className="size-4" />
          </Button>
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <StageControls fontSize={fontSize} onChangeFont={onChangeFont} />
          <Button
            size="icon"
            aria-pressed={autoScroll}
            aria-label={autoScroll ? 'Auto-scroll on' : 'Auto-scroll off'}
            title={autoScroll ? 'Auto-scroll on' : 'Auto-scroll off'}
            className={cn(autoScroll && 'border-live text-live')}
            onClick={() => onAutoScroll(!autoScroll)}
          >
            <ChevronsDown className="size-4" />
          </Button>
          <Button
            size="icon"
            className={cn(more && 'border-mark text-mark')}
            aria-expanded={more}
            aria-label="Sound and scroll settings"
            onClick={() => setMore((open) => !open)}
          >
            <SlidersHorizontal className="size-4" />
          </Button>
        </div>
      </div>

      <MicBanner block={block} onRetry={listen} onPrime={prime} />

      {more ? (
        <div className="max-h-[42vh] space-y-3 overflow-y-auto border-t border-line pt-2">
          <div role="radiogroup" aria-label="Follow mode" className="grid grid-cols-3 rounded-full border border-line p-1 text-sm font-semibold">
            {FOLLOW_MODES.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={mode === option.id}
                disabled={calPhase !== 'idle' || (option.id !== 'chords' && !speechOk)}
                onClick={() => chooseMode(option.id)}
                className={cn(
                  'h-11 rounded-full transition-colors duration-200',
                  mode === option.id ? 'bg-surface-2 text-lyric' : 'text-muted',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              onPointerDown={prime}
              onClick={() => void toggleRecord()}
              disabled={calPhase !== 'idle'}
              aria-pressed={recording}
            >
              {recording ? 'Save ref' : referenceLoaded ? 'Re-record' : 'Record ref'}
            </Button>
            <Button onPointerDown={prime} onClick={() => void calibrate()} disabled={calPhase !== 'idle'}>
              {calPhase === 'idle' ? 'Calibrate' : 'Listening'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-line"
            role="meter"
            aria-label="Chord match confidence"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
          >
            <span ref={meterRef} className="block h-full w-0 rounded-full bg-mark transition-[width] duration-200" />
          </div>
          <span ref={meterLabel} className="sr-only">
            0%
          </span>
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <label className="block text-xs text-muted">
              <span className="flex items-center justify-between">
                Mic sensitivity
                <span className="font-mono text-lyric">{sensitivity}</span>
              </span>
              <input
                className="mt-2 w-full accent-mark"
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
                className="mt-2 w-full accent-mark"
                type="range"
                min={15}
                max={60}
                value={scrollOffset}
                aria-label="Scroll position"
                onChange={(event) => onScrollOffset(Number(event.target.value))}
              />
            </label>
            <div className="flex h-11 items-end gap-0.5 sm:w-36" aria-hidden="true">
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
        </div>
      ) : (
        <span className="sr-only">
          <span ref={meterRef} />
          <span ref={meterLabel}>0%</span>
          <span aria-hidden="true">
            {PITCHES.map((pitch, pitchIndex) => (
              <span
                key={pitch}
                ref={(node) => {
                  bars.current[pitchIndex] = node;
                }}
              />
            ))}
          </span>
        </span>
      )}
    </div>
  );
}

const FOLLOW_MODES: { id: FollowMode; label: string }[] = [
  { id: 'chords', label: 'Chords' },
  { id: 'both', label: 'Both' },
  { id: 'lyrics', label: 'Lyrics' },
];

type FollowMode = 'chords' | 'both' | 'lyrics';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function readNoiseFloor(): number {
  try {
    const value = Number(localStorage.getItem('chordify.noiseFloor'));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function writeNoiseFloor(floor: number): void {
  try {
    localStorage.setItem('chordify.noiseFloor', String(floor));
  } catch {
    // The measured floor still applies until the page is reloaded.
  }
}

function readFollowMode(): FollowMode {
  try {
    const saved = localStorage.getItem('chordify.followMode');
    if (saved === 'chords' || saved === 'both' || saved === 'lyrics') return saved;
    return localStorage.getItem('chordify.lyricAssist') === 'off' ? 'chords' : 'both';
  } catch {
    return 'both';
  }
}

function writeFollowMode(mode: FollowMode): void {
  try {
    localStorage.setItem('chordify.followMode', mode);
  } catch {
    // The choice still applies for this visit when storage is blocked.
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
