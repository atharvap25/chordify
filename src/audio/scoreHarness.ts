import { chordProfile } from '../lib/musicTheory';
import { ScoreFollower, type ScoreObservation } from './ScoreFollower';

const DT = 50;

interface Played {
  cens: number[];
  attack?: number[];
  bass: number[];
  flux?: number;
  lyric?: ScoreObservation['lyric'];
}

const failures: string[] = [];

function unit(parts: Array<[number, number]>): number[] {
  const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const [pc, weight] of parts) values[pc] = weight;
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum) || 1;
  return values.map((value) => value / norm);
}

function bass(pc: number): number[] {
  return unit([[pc, 1]]);
}

/** Root and fifth strong, third barely there, so the chord still shares a pitch with its neighbour. */
function partial(root: number, fifth: number, third: number): number[] {
  return unit([
    [root, 1],
    [fifth, 0.9],
    [third, 0.12],
  ]);
}

const G = partial(7, 2, 11);
const Em = partial(4, 11, 7);
const C = partial(0, 7, 4);
const Am = partial(9, 4, 0);
const Cfull = unit([
  [0, 1],
  [4, 0.8],
  [7, 0.85],
]);
const Gfull = unit([
  [7, 1],
  [11, 0.8],
  [2, 0.85],
]);
const Cmelody = unit([
  [0, 1],
  [4, 0.75],
  [7, 0.8],
  [9, 0.55],
]);

function follow(chords: string[]): {
  play: (count: number, frame: Played) => void;
  index: () => number;
  bpm: () => number;
  jump: (index: number) => void;
} {
  const score = new ScoreFollower();
  score.setChart(chords.map((chord) => chordProfile(chord)));
  let now = 0;
  return {
    play(count: number, frame: Played) {
      for (let step = 0; step < count; step += 1) {
        now += DT;
        const lyric = frame.lyric ? { ...frame.lyric, now } : null;
        score.step({
          cens: frame.cens,
          attack: frame.attack ?? frame.cens,
          bass: frame.bass,
          flux: frame.flux ?? 0.02,
          vocalEnergy: 0,
          voiced: false,
          dt: DT,
          gated: false,
          lyric,
          now,
          wall: null,
        });
      }
    },
    index: () => score.index,
    bpm: () => score.tempo,
    jump(index: number) {
      score.setIndex(index);
    },
  };
}

function check(name: string, actual: number, expected: number): void {
  if (actual !== expected) failures.push(`${name}: index ${actual}, expected ${expected}`);
}

function similarChords(): void {
  const song = follow(['G', 'Em', 'C', 'Am']);
  song.play(8, { cens: G, bass: bass(7) });
  check('shared tones stay on G before the change', song.index(), 0);
  song.play(6, { cens: Em, bass: bass(4), flux: 0.6 });
  check('G to Em near the strum', song.index(), 1);
  song.play(10, { cens: Em, bass: bass(4) });
  song.play(6, { cens: C, bass: bass(0), flux: 0.6 });
  check('Em to C near the strum', song.index(), 2);
  song.play(10, { cens: C, bass: bass(0) });
  song.play(6, { cens: Am, bass: bass(9), flux: 0.6 });
  check('C to Am near the strum', song.index(), 3);
}

function repeatedChord(): void {
  const song = follow(['G', 'G']);
  song.play(10, { cens: G, bass: bass(7) });
  check('repeated G holds through the first half beat', song.index(), 0);
  song.play(8, { cens: G, bass: bass(7) });
  check('repeated G advances on the beat', song.index(), 1);
}

function eighthNoteTactus(): void {
  const song = follow(['G', 'G', 'G']);
  for (let step = 0; step < 20; step += 1) {
    const at = (step + 1) * DT;
    song.play(1, { cens: G, bass: bass(7), flux: at % 250 === 0 ? 0.7 : 0.02 });
  }
  check('eighth-note strums do not rush the second G', song.index(), 1);
  song.play(10, { cens: G, bass: bass(7), flux: 0.02 });
  check('eighth-note grid still reaches the third G', song.index(), 2);
  if (song.bpm() > 160) failures.push(`tactus folded the eighths, bpm ${song.bpm()}`);
}

function oneFrameMistake(): void {
  const song = follow(['C', 'G']);
  song.play(9, { cens: Cfull, bass: bass(0) });
  song.play(1, { cens: Gfull, bass: bass(7), flux: 0.8 });
  song.play(12, { cens: Cfull, bass: bass(0) });
  check('one wrong frame does not move C', song.index(), 0);
}

function melodyNote(): void {
  const song = follow(['C', 'F']);
  song.play(20, { cens: Cmelody, bass: bass(0) });
  check('a sung A on C does not leave the chord', song.index(), 0);
}

function bassVeto(): void {
  const song = follow(['G', 'Em']);
  song.play(16, { cens: G, bass: bass(7) });
  check('G stays put before the bass moves', song.index(), 0);
  song.play(16, { cens: Em, bass: bass(7), flux: 0.6 });
  check('old bass root vetoes an early Em', song.index(), 0);
  song.play(6, { cens: Em, bass: bass(4), flux: 0.6 });
  check('Em advances once the bass root arrives', song.index(), 1);
}

function repeatDoesNotRewind(): void {
  const song = follow(['G', 'C', 'G']);
  song.play(8, { cens: G, bass: bass(7) });
  song.play(8, { cens: C, bass: bass(0), flux: 0.6 });
  check('leaves the first G for C', song.index(), 1);
  song.play(4, { cens: G, bass: bass(7), flux: 0.6 });
  check('the repeated G does not rewind to the first one', song.index(), 1);
  song.play(12, { cens: G, bass: bass(7) });
  check('the repeated G continues forward', song.index(), 2);
}

function wrongStepCanStillReturn(): void {
  const song = follow(['G', 'C', 'F']);
  song.jump(1);
  song.play(6, { cens: G, bass: bass(7) });
  check('a different previous chord can still pull back', song.index(), 0);
}

function lyricJump(): void {
  const song = follow(['C', 'G', 'Am', 'F']);
  song.play(1, {
    cens: Cfull,
    bass: bass(0),
    lyric: { chordIndex: 3, at: 0, phrase: true, words: 3, now: 0 },
  });
  check('three-word lyric jumps ahead', song.index(), 3);

  const held = follow(['C', 'G', 'Am', 'F']);
  held.play(1, {
    cens: Cfull,
    bass: bass(0),
    lyric: { chordIndex: 3, at: 0, phrase: false, words: 1, now: 0 },
  });
  check('one uncertain word does not jump three chords', held.index(), 0);
}

function runScoreHarness(): string[] {
  failures.length = 0;
  similarChords();
  repeatedChord();
  eighthNoteTactus();
  oneFrameMistake();
  melodyNote();
  bassVeto();
  repeatDoesNotRewind();
  wrongStepCanStillReturn();
  lyricJump();
  return failures.slice();
}

const entry = import.meta.url;
if (entry.endsWith('scoreHarness.ts') || entry.endsWith('scoreHarness.js')) {
  const found = runScoreHarness();
  if (found.length > 0) {
    console.error(found.join('\n'));
    throw new Error(`score harness failed (${found.length})`);
  }
  console.log('score harness ok');
}
