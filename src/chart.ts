// Builds a note chart for one song and difficulty from the audio analysis. Notes sit on the measured beat
// grid (quarters, eighths or sixteenths) where the music has its strongest onsets; lanes follow the pitch
// of the guitar, chords land on big kick/crash hits, and notes ring out as long notes where the tone holds.

import { type Analysis, peakNear, sampleAt } from './analysis';
import type { Song } from './songs';

export type Difficulty = 'Easy' | 'Medium' | 'Hard' | 'Expert';
export const DIFFICULTIES: Difficulty[] = ['Easy', 'Medium', 'Hard', 'Expert'];

export interface Note {
  time: number;
  lane: number;
  end: number; // equal to time for a plain note, later for a long (sustained) note
  star: boolean;
  phrase: number; // star phrase id, -1 if none
}

export interface BeatLine {
  time: number;
  bar: boolean;
}

export interface Chart {
  song: Song;
  difficulty: Difficulty;
  notes: Note[];
  beats: BeatLine[];
  phrases: number;
  lanes: number;
  lookahead: number; // seconds of music visible on the highway
  period: number;
  duration: number;
}

interface Params {
  lanes: number;
  maxSub: number; // finest grid: 1 = quarter notes, 2 = eighths, 4 = sixteenths
  minGap: number; // seconds between notes, at least
  nps: number; // target notes per second where the music plays
  minStrength: number;
  chordRate: number;
  tripleRate: number;
  sustainGap: number;
  sustainRate: number; // share of notes that should become long notes, at least
  densityWeight: number; // how much the song's density applies at this difficulty
  maxJump: number;
  lookahead: number;
}

const PARAMS: Record<Difficulty, Params> = {
  Easy: { lanes: 3, maxSub: 1, minGap: 0.5, nps: 1.4, minStrength: 0.3, chordRate: 0, tripleRate: 0, sustainGap: 0.9, sustainRate: 0.06, densityWeight: 0.3, maxJump: 2, lookahead: 1.9 },
  Medium: { lanes: 4, maxSub: 2, minGap: 0.26, nps: 2.6, minStrength: 0.24, chordRate: 0.07, tripleRate: 0, sustainGap: 0.75, sustainRate: 0.05, densityWeight: 0.5, maxJump: 2, lookahead: 1.55 },
  Hard: { lanes: 5, maxSub: 2, minGap: 0.14, nps: 4.3, minStrength: 0.18, chordRate: 0.14, tripleRate: 0, sustainGap: 0.6, sustainRate: 0.045, densityWeight: 0.8, maxJump: 3, lookahead: 1.25 },
  Expert: { lanes: 5, maxSub: 4, minGap: 0.068, nps: 7.4, minStrength: 0.12, chordRate: 0.2, tripleRate: 0.3, sustainGap: 0.5, sustainRate: 0.04, densityWeight: 1, maxJump: 4, lookahead: 1.0 },
};

interface Slot {
  time: number;
  index: number;
  strength: number;
  weight: number;
  beat: boolean;
  down: boolean;
}

/** Small deterministic hash in 0..1, so the same audio always gives the same chart. */
const hash = (x: number): number => {
  const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};

export function buildChart(an: Analysis, song: Song, difficulty: Difficulty): Chart {
  const p = PARAMS[difficulty];
  const P = an.period;
  const bpb = song.beatsPerBar;
  let sub = 1;
  for (const s of [4, 2, 1]) {
    if (s <= p.maxSub && P / s >= p.minGap * 0.98) {
      sub = s;
      break;
    }
  }
  const unit = P / sub;
  const gapSlots = Math.max(1, Math.ceil(p.minGap / unit - 1e-6));

  // Grid slots with their onset strength.
  const slots: Slot[] = [];
  let active = 0;
  for (let i = 0; ; i++) {
    const time = an.firstBeat + i * unit;
    if (time > an.duration - 0.4) break;
    if (time < 0.3) continue;
    const loud = sampleAt(an.energy, an.fps, time + 0.03);
    if (loud < 0.07) continue;
    active += unit;
    const beatIndex = Math.floor(i / sub);
    const j = i % sub;
    const beat = j === 0;
    const down = beat && (((beatIndex - an.downbeat) % bpb) + bpb) % bpb === 0;
    const weight = down ? 1.25 : beat ? 1.1 : j * 2 === sub ? 1.0 : 0.86;
    slots.push({ time, index: i, strength: peakNear(an.onset, an.fps, time, 0.03), weight, beat, down });
  }

  // Strongest onsets first, keeping notes at least minGap apart.
  const target = Math.round(p.nps * (1 + (song.density - 1) * p.densityWeight) * active);
  const taken = new Map<number, Slot>();
  const free = (index: number): boolean => {
    for (let k = index - gapSlots + 1; k < index + gapSlots; k++) if (taken.has(k)) return false;
    return true;
  };
  const ranked = [...slots].sort((a, b) => b.strength * b.weight - a.strength * a.weight);
  for (const slot of ranked) {
    if (taken.size >= target) break;
    if (slot.strength < p.minStrength) break;
    if (free(slot.index)) taken.set(slot.index, slot);
  }
  // Keep every loud bar playable: a bar with music but no note gets its strongest slot.
  const barLength = P * bpb;
  const bars = new Map<number, Slot[]>();
  for (const slot of slots) {
    const bar = Math.floor((slot.time - an.firstBeat - an.downbeat * P) / barLength);
    const list = bars.get(bar) ?? [];
    list.push(slot);
    bars.set(bar, list);
  }
  for (const list of bars.values()) {
    if (list.some((s) => taken.has(s.index))) continue;
    const loud = list.reduce((sum, s) => sum + sampleAt(an.energy, an.fps, s.time), 0) / list.length;
    if (loud < 0.25) continue;
    const best = [...list].sort((a, b) => b.strength * b.weight - a.strength * a.weight)[0];
    if (best && best.strength > 0.05 && free(best.index)) taken.set(best.index, best);
  }
  const picked = [...taken.values()].sort((a, b) => a.time - b.time);

  // Lanes from the pitch contour, ranked against the surrounding few seconds so each section uses all lanes.
  const feature = picked.map((slot) => {
    const pitches: number[] = [];
    for (let k = 0; k < 5; k++) pitches.push(sampleAt(an.pitch, an.fps, slot.time + 0.01 + k * 0.012));
    pitches.sort((a, b) => a - b);
    const low = peakNear(an.low, an.fps, slot.time, 0.03);
    const high = peakNear(an.high, an.fps, slot.time, 0.03);
    const bias = (high - low) / (high + low + 0.2);
    return pitches[2]! + 0.35 * bias;
  });
  const L = p.lanes;
  const lanes: number[] = [];
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < picked.length; i++) {
    const t = picked[i]!.time;
    while (picked[lo]!.time < t - 3) lo++;
    while (hi + 1 < picked.length && picked[hi + 1]!.time <= t + 3) hi++;
    let below = 0;
    for (let k = lo; k <= hi; k++) {
      if (feature[k]! < feature[i]!) below++;
      else if (feature[k] === feature[i] && k !== i) below += 0.5;
    }
    const rank = (below + 0.5) / (hi - lo + 1);
    lanes.push(Math.min(L - 1, Math.floor(rank * L)));
  }
  // Playability: limit jumps between quick notes, and turn long one-lane machine-gun runs into short runs.
  let run = 1;
  for (let i = 1; i < lanes.length; i++) {
    const gap = picked[i]!.time - picked[i - 1]!.time;
    const prev = lanes[i - 1]!;
    let lane = lanes[i]!;
    if (gap < 0.22) lane = Math.max(prev - p.maxJump, Math.min(prev + p.maxJump, lane));
    if (lane === prev && gap < 0.18) {
      run++;
      if (run > 3) {
        const up = feature[i]! >= feature[i - 1]!;
        lane = up ? (prev + 1 < L ? prev + 1 : prev - 1) : prev - 1 >= 0 ? prev - 1 : prev + 1;
        run = 1;
      }
    } else if (lane !== prev) run = 1;
    lanes[i] = lane;
  }

  // Groups (a single note or a chord) per time.
  interface Group {
    time: number;
    lanes: number[];
    end: number;
    slot: Slot;
  }
  const groups: Group[] = picked.map((slot, i) => ({ time: slot.time, lanes: [lanes[i]!], end: slot.time, slot }));

  // Long notes: after a note, while the guitar keeps ringing with no new guitar attack, the note is held and
  // the drum-only hits under it are dropped. Otherwise a long gap before the next note can still ring out.
  // How long the guitar rings after time t with no attack stronger than `attack`.
  const ringFor = (t: number, attack: number): number => {
    const startTone = sampleAt(an.tone, an.fps, t + 0.05);
    if (startTone < 0.45) return 0;
    const limit = Math.min(t + 6, an.duration - 0.2);
    let e = t + 0.08;
    while (e < limit) {
      if (peakNear(an.guitar, an.fps, e, 0.012) > attack) break;
      if (sampleAt(an.tone, an.fps, e) < startTone * 0.6) break;
      e += 0.01;
    }
    return e - t;
  };
  // Songs with constant rhythm-guitar chugging never go fully quiet, so the attack level that ends a long note
  // is raised until the song's calmest stretches give enough long notes.
  const wanted = Math.max(3, Math.round(groups.length * p.sustainRate));
  let attack = 0.38;
  for (const level of [0.38, 0.5, 0.65, 0.8, 1.0]) {
    attack = level;
    let count = 0;
    for (const g of groups) if (ringFor(g.time, level) >= p.sustainGap && ++count >= wanted) break;
    if (count >= wanted) break;
  }
  const kept: Group[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    kept.push(g);
    const ring = ringFor(g.time, attack);
    const e = g.time + ring;
    const nextTime = i + 1 < groups.length ? groups[i + 1]!.time : an.duration;
    if (e - g.time >= p.sustainGap) {
      const end = e - Math.max(0.1, P * 0.35);
      if (end - g.time >= 0.3) {
        g.end = end;
        while (i + 1 < groups.length && groups[i + 1]!.time < e - 0.02) i++;
      }
    } else if (nextTime - g.time >= p.sustainGap * 1.6 && sampleAt(an.energy, an.fps, (g.time + nextTime) / 2) > 0.3) {
      const end = nextTime - Math.max(0.12, P * 0.5);
      if (end - g.time >= 0.3) g.end = end;
    }
  }
  groups.length = 0;
  groups.push(...kept);

  // Chords on big hits: kicks and crashes on the beat.
  if (p.chordRate > 0) {
    const candidates = groups
      .map((g, i) => ({ g, i, power: peakNear(an.low, an.fps, g.time, 0.03) + peakNear(an.high, an.fps, g.time, 0.03) }))
      .filter(({ g, i }) => {
        if (!g.slot.beat) return false;
        const before = i > 0 ? g.time - groups[i - 1]!.time : 9;
        const after = i + 1 < groups.length ? groups[i + 1]!.time - g.time : 9;
        return Math.min(before, after) >= (difficulty === 'Expert' ? 0.13 : 0.2);
      })
      .sort((a, b) => b.power - a.power);
    const count = Math.round(groups.length * p.chordRate);
    candidates.slice(0, count).forEach(({ g }, rank) => {
      const base = g.lanes[0]!;
      const triple = difficulty === 'Expert' && g.slot.down && rank < count * p.tripleRate;
      if (triple) {
        const spread = hash(g.time) < 0.5 ? 1 : 2;
        const start = Math.max(0, Math.min(L - 1 - spread * 2, base - spread));
        g.lanes = [start, start + spread, start + spread * 2];
      } else {
        const offset = L >= 5 && hash(g.time) < 0.4 ? 1 : 2;
        const other = base + offset < L ? base + offset : base - offset;
        g.lanes = [Math.min(base, other), Math.max(base, other)];
      }
    });
  }

  // Star Power phrases: two bars out of every eight.
  let phrases = 0;
  const phraseOf = new Map<Group, number>();
  const barOf = (t: number): number => Math.floor((t - an.firstBeat - an.downbeat * P) / barLength);
  const lastBar = barOf(an.duration);
  for (let b = 4; b + 1 < lastBar; b += 8) {
    const members = groups.filter((g) => {
      const bar = barOf(g.time);
      return bar === b || bar === b + 1;
    });
    if (members.length < 3) continue;
    for (const g of members) phraseOf.set(g, phrases);
    phrases++;
  }

  const notes: Note[] = [];
  for (const g of groups) {
    const phrase = phraseOf.get(g) ?? -1;
    for (const lane of g.lanes) notes.push({ time: g.time, lane, end: g.end, star: phrase >= 0, phrase });
  }
  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);

  const beats: BeatLine[] = [];
  for (let k = 0; an.firstBeat + k * P < an.duration + P; k++) {
    beats.push({ time: an.firstBeat + k * P, bar: (((k - an.downbeat) % bpb) + bpb) % bpb === 0 });
  }

  return { song, difficulty, notes, beats, phrases, lanes: L, lookahead: p.lookahead, period: P, duration: an.duration };
}
