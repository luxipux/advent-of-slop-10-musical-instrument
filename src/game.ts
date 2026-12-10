// Rules: judging hits, score, combo, multiplier, Star Power, rock meter, long notes, and the bot.

import type { Chart, Difficulty, Note } from './chart';

export type Judgement = 'Perfect' | 'Good' | 'Miss';

export interface PlayNote extends Note {
  id: number;
  hit: boolean;
  missed: boolean;
  holding: boolean;
  dropped: boolean;
  held: number; // long note scored up to this time
}

export type GameEvent =
  | { type: 'hit'; lane: number; judgement: Judgement; star: boolean; chord: boolean }
  | { type: 'miss'; lane: number }
  | { type: 'ghost'; lane: number }
  | { type: 'phrase' }
  | { type: 'phrase-broken' }
  | { type: 'star-on' }
  | { type: 'star-off' }
  | { type: 'streak'; combo: number }
  | { type: 'fail' };

export const LANES = 5;
const PERFECT = 0.05;
const POINTS = { Perfect: 50, Good: 30 };
const SUSTAIN_PER_BEAT = 25;
const MISS_DRAIN: Record<Difficulty, number> = { Easy: 0.03, Medium: 0.032, Hard: 0.034, Expert: 0.036 };

export class Game {
  readonly notes: PlayNote[];
  readonly good: number;
  score = 0;
  combo = 0;
  maxCombo = 0;
  perfect = 0;
  goodHits = 0;
  misses = 0;
  rock = 0.6;
  star = 0; // Star Power meter, 0..1
  starActive = false;
  failed = false;
  readonly pressed = new Array<boolean>(LANES).fill(false);
  readonly botPressedUntil = new Array<number>(LANES).fill(-9);
  readonly events: GameEvent[] = [];
  readonly baseScore: number;
  private next = 0;
  private lastTime = -Infinity;
  private holding = new Array<PlayNote | null>(LANES).fill(null);
  private phraseLeft: number[];
  private phraseBroken: boolean[];
  private errorSum = 0;
  private errorCount = 0;

  constructor(
    readonly chart: Chart,
    readonly autoplay: boolean,
  ) {
    this.notes = chart.notes.map((n, id) => ({ ...n, id, hit: false, missed: false, holding: false, dropped: false, held: n.time }));
    this.good = chart.difficulty === 'Easy' || chart.difficulty === 'Medium' ? 0.12 : 0.105;
    this.phraseLeft = new Array<number>(chart.phrases).fill(0);
    this.phraseBroken = new Array<boolean>(chart.phrases).fill(false);
    for (const n of this.notes) if (n.phrase >= 0) this.phraseLeft[n.phrase]!++;
    this.baseScore = this.notes.reduce(
      (sum, n) => sum + POINTS.Perfect + ((n.end - n.time) / chart.period) * SUSTAIN_PER_BEAT,
      0,
    );
  }

  get multiplier(): number {
    return Math.min(4, 1 + Math.floor(this.combo / 10)) * (this.starActive ? 2 : 1);
  }

  get total(): number {
    return this.notes.length;
  }

  get accuracy(): number {
    const judged = this.perfect + this.goodHits + this.misses;
    return judged === 0 ? 1 : (this.perfect + this.goodHits) / judged;
  }

  get averageError(): number | null {
    return this.errorCount === 0 ? null : this.errorSum / this.errorCount;
  }

  get stars(): number {
    if (this.failed) return 0;
    const ratio = this.score / Math.max(1, this.baseScore);
    return [0.3, 0.9, 1.6, 2.3, 2.9].filter((t) => ratio >= t).length;
  }

  press(lane: number, time: number): void {
    if (this.failed) return;
    this.pressed[lane] = true;
    let best: PlayNote | null = null;
    for (let i = this.next; i < this.notes.length; i++) {
      const n = this.notes[i]!;
      if (n.time > time + this.good) break;
      if (n.hit || n.missed || n.lane !== lane) continue;
      if (Math.abs(n.time - time) <= this.good) {
        best = n;
        break;
      }
    }
    if (best) this.hitNote(best, time);
    else {
      this.events.push({ type: 'ghost', lane });
      if (this.chart.difficulty === 'Hard' || this.chart.difficulty === 'Expert') this.rock = Math.max(0, this.rock - 0.012);
      this.checkFail();
    }
  }

  release(lane: number, time: number): void {
    this.pressed[lane] = false;
    const h = this.holding[lane];
    if (!h) return;
    this.scoreSustain(h, Math.min(time, h.end));
    if (time < h.end - 0.1) h.dropped = true;
    h.holding = false;
    this.holding[lane] = null;
  }

  activateStar(): boolean {
    if (this.starActive || this.star < 0.5 || this.failed) return false;
    this.starActive = true;
    this.events.push({ type: 'star-on' });
    return true;
  }

  update(time: number): void {
    const dt = Number.isFinite(this.lastTime) ? Math.max(0, time - this.lastTime) : 0;
    this.lastTime = time;
    if (this.failed) return;

    if (this.autoplay) {
      for (let i = this.next; i < this.notes.length; i++) {
        const n = this.notes[i]!;
        if (n.time > time) break;
        if (!n.hit && !n.missed) {
          this.hitNote(n, n.time);
          this.botPressedUntil[n.lane] = Math.max(n.end, n.time + 0.07);
        }
      }
      if (!this.starActive && this.star >= 0.5) this.activateStar();
    }

    for (let i = this.next; i < this.notes.length; i++) {
      const n = this.notes[i]!;
      if (n.time >= time - this.good) break;
      if (!n.hit && !n.missed) this.missNote(n);
    }
    while (this.next < this.notes.length && (this.notes[this.next]!.hit || this.notes[this.next]!.missed)) this.next++;

    for (let lane = 0; lane < LANES; lane++) {
      const h = this.holding[lane];
      if (!h) continue;
      this.scoreSustain(h, Math.min(time, h.end));
      if (time >= h.end) {
        h.holding = false;
        this.holding[lane] = null;
      }
    }

    if (this.starActive) {
      this.star -= dt / (this.chart.period * 32);
      if (this.star <= 0) {
        this.star = 0;
        this.starActive = false;
        this.events.push({ type: 'star-off' });
      }
    }
  }

  isHolding(lane: number): boolean {
    return this.holding[lane] !== null;
  }

  /** Index of the first note not yet hit or missed, to draw from. */
  get cursor(): number {
    return this.next;
  }

  private hitNote(n: PlayNote, time: number): void {
    const error = time - n.time;
    const judgement: Judgement = Math.abs(error) <= PERFECT ? 'Perfect' : 'Good';
    n.hit = true;
    this.errorSum += error;
    this.errorCount++;
    if (judgement === 'Perfect') this.perfect++;
    else this.goodHits++;
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.score += POINTS[judgement] * this.multiplier;
    this.rock = Math.min(1, this.rock + (this.starActive ? 0.035 : 0.018));
    const chord = this.notes[n.id - 1]?.time === n.time || this.notes[n.id + 1]?.time === n.time;
    this.events.push({ type: 'hit', lane: n.lane, judgement, star: n.star, chord });
    if (this.combo % 50 === 0) this.events.push({ type: 'streak', combo: this.combo });
    if (n.end > n.time) {
      const old = this.holding[n.lane];
      if (old) old.holding = false;
      n.holding = true;
      n.held = n.time;
      this.holding[n.lane] = n;
    }
    if (n.phrase >= 0) {
      this.phraseLeft[n.phrase]!--;
      if (this.phraseLeft[n.phrase] === 0 && !this.phraseBroken[n.phrase]) {
        this.star = Math.min(1, this.star + 0.25);
        this.events.push({ type: 'phrase' });
      }
    }
  }

  private missNote(n: PlayNote): void {
    n.missed = true;
    this.misses++;
    this.combo = 0;
    this.rock = Math.max(0, this.rock - MISS_DRAIN[this.chart.difficulty]);
    this.events.push({ type: 'miss', lane: n.lane });
    if (n.phrase >= 0 && !this.phraseBroken[n.phrase]) {
      this.phraseBroken[n.phrase] = true;
      this.events.push({ type: 'phrase-broken' });
    }
    this.checkFail();
  }

  private scoreSustain(n: PlayNote, until: number): void {
    if (until <= n.held) return;
    this.score += ((until - n.held) / this.chart.period) * SUSTAIN_PER_BEAT * this.multiplier;
    n.held = until;
  }

  private checkFail(): void {
    if (this.autoplay || this.failed || this.rock > 0) return;
    this.failed = true;
    this.events.push({ type: 'fail' });
  }
}

/** The bot's score over time on a chart, for the "beat the bot" race. */
export function botTimeline(chart: Chart): { step: number; scores: Float32Array; final: number } {
  const game = new Game(chart, true);
  const step = 1 / 60;
  const end = chart.duration + 1;
  const scores = new Float32Array(Math.ceil(end / step) + 1);
  for (let i = 0; i < scores.length; i++) {
    game.update(i * step);
    scores[i] = game.score;
  }
  game.events.length = 0;
  return { step, scores, final: Math.round(game.score) };
}
