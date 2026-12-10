// Canvas renderer: stage lights, crowd, a perspective neon highway, gems, long notes, flames, sparks and HUD.

import { type Game, type GameEvent, LANES } from './game';
import type { Chart } from './chart';

export const LANE_COLORS = ['#22f56a', '#ff2a48', '#ffe02a', '#2a8cff', '#ff8a1c'];
const LANE_KEYS = ['A', 'S', 'D', 'F', 'G'];
const STAR_BLUE = '#46e6ff';
const FONT = "'Arial Black', 'Arial Bold', Impact, system-ui, sans-serif";

export interface Hud {
  title: string;
  artist: string;
  difficulty: string;
  progress: number;
  demo: boolean;
  botScore: number | null;
  keyLabels: boolean;
}

interface Particle {
  kind: 'flame' | 'spark' | 'ring';
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
}

interface Popup {
  text: string;
  color: string;
  life: number;
  max: number;
  size: number;
  y: number;
}

interface Fan {
  x: number;
  row: number;
  height: number;
  head: number;
  phase: number;
  arms: number; // hype level above which the arms go up
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (x: number, a = 0, b = 1): number => Math.max(a, Math.min(b, x));

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const rgba = (hex: string, a: number): string => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

/** Soft round sprite, drawn once, scaled for every flame particle. */
function makeGlow(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, rgba(color, 1));
  grad.addColorStop(0.35, rgba(color, 0.55));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  w = 0;
  h = 0;
  private dpr = 1;
  private cx = 0;
  private strumY = 0;
  private topY = 0;
  private vy = 0;
  private hw = 0;
  private readonly sFar = 0.3;
  private readonly K = 1 / 0.3 - 1;
  private particles: Particle[] = [];
  private popup: Popup | null = null;
  private banner: Popup | null = null;
  private fans: Fan[] = [];
  private glows: Map<string, HTMLCanvasElement> = new Map();
  private flash = new Array<number>(LANES).fill(0);
  private shake = 0;
  private hype = 0.5;
  private bg: CanvasGradient | null = null;
  private highwayFill: CanvasGradient | null = null;
  private laneFills: CanvasGradient[] = [];
  speed = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    for (const c of ['#fff6c8', '#ffd23c', '#ff8a1c', '#ff3a14', STAR_BLUE, '#ffffff', ...LANE_COLORS]) this.glows.set(c, makeGlow(c));
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    const narrow = this.w < this.h * 0.8;
    this.cx = this.w / 2;
    this.strumY = this.h * (narrow ? 0.8 : 0.83);
    this.topY = this.h * (narrow ? 0.27 : 0.1);
    this.vy = (this.topY - this.strumY * this.sFar) / (1 - this.sFar);
    this.hw = Math.min(this.w * 0.47, this.h * 0.42);
    const ctx = this.ctx;
    this.bg = ctx.createRadialGradient(this.w / 2, this.h * 0.15, 0, this.w / 2, this.h * 0.3, Math.max(this.w, this.h));
    this.bg.addColorStop(0, '#2a0f45');
    this.bg.addColorStop(0.45, '#12081f');
    this.bg.addColorStop(1, '#040208');
    const far = this.project(1, 0).y;
    const near = this.project(-0.14, 0).y;
    this.highwayFill = ctx.createLinearGradient(0, far, 0, near);
    this.highwayFill.addColorStop(0, 'rgba(14,8,26,0)');
    this.highwayFill.addColorStop(0.18, 'rgba(14,8,26,0.9)');
    this.highwayFill.addColorStop(1, 'rgba(8,6,14,0.97)');
    this.laneFills = LANE_COLORS.map((c) => {
      const g = ctx.createLinearGradient(0, far, 0, near);
      g.addColorStop(0, rgba(c, 0));
      g.addColorStop(1, rgba(c, 1));
      return g;
    });
    this.fans = [];
    for (let row = 0; row < 2; row++) {
      const spacing = row === 0 ? 34 : 26;
      for (let x = -10; x < this.w + 20; x += spacing) {
        const r = Math.sin(x * 7.13 + row * 3.1) * 0.5 + 0.5;
        this.fans.push({
          x: x + (r - 0.5) * 12,
          row,
          height: (row === 0 ? 52 : 40) + r * 20,
          head: (row === 0 ? 11 : 9) + r * 3,
          phase: r * 1.4,
          arms: 0.25 + ((x * 13.7 + row * 5) % 7) / 10,
        });
      }
    }
  }

  // Perspective: d = 0 at the strum line, 1 at the far end; xn = -1..1 across the highway.
  private scale(d: number): number {
    return 1 / (1 + this.K * d);
  }

  private project(d: number, xn: number): { x: number; y: number; s: number } {
    const s = this.scale(d);
    return { x: this.cx + xn * this.hw * s, y: this.vy + (this.strumY - this.vy) * s, s };
  }

  private laneX(lane: number): number {
    return -1 + (2 * lane + 1) / LANES;
  }

  /** Lane under a touch, or -1 when the touch is outside the playing area. */
  laneAt(x: number, y: number): number {
    if (y < this.topY + (this.strumY - this.topY) * 0.45) return -1;
    const xn = (x - this.cx) / this.hw;
    if (Math.abs(xn) > 1.35) return -1;
    return Math.max(0, Math.min(LANES - 1, Math.floor(((xn + 1) / 2) * LANES)));
  }

  private fretPos(lane: number): { x: number; y: number } {
    const p = this.project(0, this.laneX(lane));
    return { x: p.x, y: p.y };
  }

  consume(events: GameEvent[], game: Game): void {
    for (const e of events) {
      if (e.type === 'hit') {
        this.burst(e.lane, e.chord ? 1.25 : 1, game.starActive || e.star);
        this.flash[e.lane] = 1;
        if (!e.chord || e.lane === 0) this.setPopup(e.judgement === 'Perfect' ? 'PERFECT' : 'GOOD', e.judgement === 'Perfect' ? '#ffe45c' : '#5cf2ff');
      } else if (e.type === 'miss') {
        this.setPopup('MISS', '#ff3c5a');
      } else if (e.type === 'phrase') {
        this.setBanner(game.star >= 0.5 && !game.starActive ? 'STAR POWER READY!' : 'STAR POWER +', STAR_BLUE);
      } else if (e.type === 'star-on') {
        this.setBanner('STAR POWER!', STAR_BLUE);
        this.shake = 1;
      } else if (e.type === 'streak') {
        this.setBanner(`${e.combo} NOTE STREAK!`, '#ffb43c');
      }
    }
    events.length = 0;
  }

  private setPopup(text: string, color: string): void {
    this.popup = { text, color, life: 0.45, max: 0.45, size: 1, y: 0 };
  }

  private setBanner(text: string, color: string): void {
    this.banner = { text, color, life: 1.6, max: 1.6, size: 1, y: 0 };
  }

  private burst(lane: number, power: number, star: boolean): void {
    const { x, y } = this.fretPos(lane);
    const unit = this.hw / 300;
    const n = Math.round(16 * power);
    for (let i = 0; i < n; i++) {
      this.particles.push({
        kind: 'flame',
        x: x + (Math.random() - 0.5) * 30 * unit,
        y,
        vx: (Math.random() - 0.5) * 90 * unit,
        vy: -(220 + Math.random() * 380) * unit,
        life: 0.3 + Math.random() * 0.35,
        max: 0.6,
        size: (18 + Math.random() * 22) * unit,
        color: star ? STAR_BLUE : '',
      });
    }
    for (let i = 0; i < 10 * power; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      const v = (300 + Math.random() * 520) * unit;
      this.particles.push({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 0.35 + Math.random() * 0.4,
        max: 0.75,
        size: 2,
        color: star ? '#bff8ff' : '#ffd77a',
      });
    }
    this.particles.push({ kind: 'ring', x, y, vx: 0, vy: 0, life: 0.28, max: 0.28, size: 0.17 * this.hw, color: star ? STAR_BLUE : LANE_COLORS[lane]! });
  }

  private sustainSparks(lane: number, star: boolean): void {
    const { x, y } = this.fretPos(lane);
    const unit = this.hw / 300;
    for (let i = 0; i < 2; i++) {
      this.particles.push({
        kind: 'flame',
        x: x + (Math.random() - 0.5) * 20 * unit,
        y,
        vx: (Math.random() - 0.5) * 50 * unit,
        vy: -(150 + Math.random() * 200) * unit,
        life: 0.2 + Math.random() * 0.2,
        max: 0.4,
        size: (10 + Math.random() * 12) * unit,
        color: star ? STAR_BLUE : '',
      });
    }
    if (Math.random() < 0.6) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2;
      const v = (250 + Math.random() * 300) * unit;
      this.particles.push({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.3, max: 0.4, size: 2, color: '#ffe9a8' });
    }
  }

  draw(game: Game | null, chart: Chart | null, time: number, hud: Hud | null, dt: number): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const star = game?.starActive ?? false;
    const period = chart?.period ?? 0.5;
    const beatPos = chart ? (time - (chart.beats[0]?.time ?? 0)) / period : time * 2;
    const beatPhase = beatPos - Math.floor(beatPos);
    const pulse = time > 0 ? Math.exp(-beatPhase * period * 9) : 0;
    const barIndex = Math.max(0, Math.floor(beatPos / (chart?.song.beatsPerBar ?? 4)));
    if (game) {
      const target = clamp(game.rock * 0.65 + Math.min(game.combo, 80) / 80 * 0.35 + (star ? 0.2 : 0));
      this.hype = lerp(this.hype, target, Math.min(1, dt * 2));
    }

    ctx.fillStyle = this.bg ?? '#000';
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawLights(time, pulse, barIndex, star);
    this.drawCrowd(beatPhase, pulse);

    this.shake = Math.max(0, this.shake - dt * 3);
    ctx.save();
    if (this.shake > 0) ctx.translate((Math.random() - 0.5) * this.shake * 8, (Math.random() - 0.5) * this.shake * 8);
    this.drawHighway(chart, time, pulse, star);
    if (game && chart) {
      this.drawNotes(game, chart, time, star);
    }
    this.drawFrets(game, time, hud?.keyLabels ?? false);
    this.drawParticles(dt);
    ctx.restore();

    if (game && hud) this.drawHud(game, hud, dt, pulse);
  }

  private drawLights(time: number, pulse: number, bar: number, star: boolean): void {
    const ctx = this.ctx;
    const palette = star ? [STAR_BLUE, '#7a5cff', STAR_BLUE] : ['#ff2bd6', '#ff8a1c', '#7a5cff', '#ff2a48', '#2a8cff'];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const beams = 6;
    for (let i = 0; i < beams; i++) {
      const sx = this.w * (0.06 + (i / (beams - 1)) * 0.88);
      const sy = -10;
      const angle = Math.sin(time * 0.55 + i * 1.9) * 0.5 + (i < beams / 2 ? 0.25 : -0.25);
      const len = this.h * 1.25;
      const spread = 0.12;
      const color = palette[(((i + bar) % palette.length) + palette.length) % palette.length]!;
      const intensity = 0.1 + 0.22 * pulse * (0.4 + this.hype);
      const grad = ctx.createLinearGradient(sx, sy, sx + Math.sin(angle) * len, sy + Math.cos(angle) * len);
      grad.addColorStop(0, rgba(color, intensity * 1.6));
      grad.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.sin(angle - spread) * len, sy + Math.cos(angle - spread) * len);
      ctx.lineTo(sx + Math.sin(angle + spread) * len, sy + Math.cos(angle + spread) * len);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawCrowd(beatPhase: number, pulse: number): void {
    const ctx = this.ctx;
    const hype = this.hype;
    for (const row of [1, 0]) {
      const base = this.h + (row === 0 ? 6 : -22);
      ctx.fillStyle = row === 0 ? '#050309' : '#0b0614';
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineCap = 'round';
      for (const f of this.fans) {
        if (f.row !== row) continue;
        const bounce = Math.max(0, Math.sin((beatPhase + f.phase) * Math.PI * 2)) * (3 + 16 * hype);
        const top = base - f.height - bounce;
        ctx.beginPath();
        ctx.arc(f.x, top, f.head, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(f.x - f.head * 1.5, top + f.head * 0.9, f.head * 3, f.height, f.head);
        ctx.fill();
        if (hype > f.arms) {
          ctx.lineWidth = f.head * 0.55;
          const lift = 0.6 + 0.4 * Math.sin((beatPhase + f.phase) * Math.PI * 2);
          ctx.beginPath();
          ctx.moveTo(f.x - f.head * 1.1, top + f.head * 1.4);
          ctx.lineTo(f.x - f.head * 1.9, top - f.head * 2.2 * lift);
          ctx.moveTo(f.x + f.head * 1.1, top + f.head * 1.4);
          ctx.lineTo(f.x + f.head * 1.9, top - f.head * 2.2 * lift);
          ctx.stroke();
        }
      }
    }
    // Rim light on the crowd from the stage.
    const grad = this.ctx.createLinearGradient(0, this.h - 110, 0, this.h);
    grad.addColorStop(0, `rgba(255,60,200,${0.05 + 0.08 * pulse * hype})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, this.h - 110, this.w, 110);
  }

  private drawHighway(chart: Chart | null, time: number, pulse: number, star: boolean): void {
    const ctx = this.ctx;
    const dNear = -0.14;
    const a = this.project(dNear, -1.06);
    const b = this.project(dNear, 1.06);
    const c = this.project(1, 1.06);
    const d = this.project(1, -1.06);
    ctx.fillStyle = this.highwayFill ?? '#0e081a';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
    ctx.fill();

    // Lane tints and dividers.
    for (let lane = 0; lane < LANES; lane++) {
      const l = this.laneX(lane);
      const p0 = this.project(dNear, l - 0.2);
      const p1 = this.project(dNear, l + 0.2);
      const p2 = this.project(1, l + 0.2);
      const p3 = this.project(1, l - 0.2);
      ctx.fillStyle = this.laneFills[lane] ?? '#000';
      ctx.globalAlpha = 0.07 + this.flash[lane]! * 0.18;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.beginPath();
    for (let i = 1; i < LANES; i++) {
      const xn = -1 + (2 * i) / LANES;
      const p0 = this.project(dNear, xn);
      const p1 = this.project(1, xn);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    }
    ctx.stroke();

    // Beat and bar lines scrolling with the music.
    if (chart) {
      const look = chart.lookahead / this.speed;
      const lineColor = star ? '#7ff0ff' : '#ffffff';
      for (const beat of chart.beats) {
        const dd = (beat.time - time) / look;
        if (dd < dNear || dd > 1) continue;
        const l = this.project(dd, -1.02);
        const r = this.project(dd, 1.02);
        const fade = clamp((1 - dd) / 0.25);
        ctx.strokeStyle = rgba(lineColor, (beat.bar ? 0.42 : 0.14) * fade);
        ctx.lineWidth = (beat.bar ? 3 : 1.5) * l.s;
        ctx.beginPath();
        ctx.moveTo(l.x, l.y);
        ctx.lineTo(r.x, r.y);
        ctx.stroke();
      }
    }

    // Neon rails.
    const rail = star ? STAR_BLUE : '#ff2bd6';
    ctx.save();
    for (const side of [-1.06, 1.06]) {
      const p0 = this.project(dNear, side);
      const p1 = this.project(1, side);
      ctx.strokeStyle = rgba(rail, 0.12 + 0.18 * pulse);
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
      ctx.lineWidth = 3;
      const g = ctx.createLinearGradient(0, p1.y, 0, p0.y);
      g.addColorStop(0, rgba(rail, 0));
      g.addColorStop(0.3, rgba(rail, 0.9));
      g.addColorStop(1, rgba(rail, 1));
      ctx.strokeStyle = g;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
    ctx.restore();

    // Strum bar.
    const l = this.project(0, -1.06);
    const r = this.project(0, 1.06);
    ctx.strokeStyle = star ? `rgba(70,230,255,${0.15 + 0.2 * pulse})` : `rgba(255,255,255,${0.08 + 0.14 * pulse})`;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(l.x, l.y);
    ctx.lineTo(r.x, r.y);
    ctx.stroke();
    ctx.strokeStyle = star ? 'rgba(150,245,255,0.85)' : 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  private drawNotes(game: Game, chart: Chart, time: number, star: boolean): void {
    const ctx = this.ctx;
    const look = chart.lookahead / this.speed;
    const notes = game.notes;
    // Long-note tails behind gems; the cursor skips everything already judged, but held tails start earlier.
    let first = game.cursor;
    while (first > 0 && notes[first - 1]!.end > time - 0.5) first--;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = notes.length - 1; i >= first; i--) {
        const n = notes[i]!;
        if ((n.time - time) / look > 1.02) continue;
        if (pass === 0) {
          if (n.end > n.time) this.drawTail(n.lane, n, time, look, star, game.isHolding(n.lane) && n.holding);
        } else if (!n.hit) {
          const dd = (n.time - time) / look;
          if (dd < -0.16) continue;
          this.drawGem(n.lane, dd, n.star, star, n.missed);
        }
      }
    }
    for (let lane = 0; lane < LANES; lane++) if (game.isHolding(lane)) this.sustainSparks(lane, star);
  }

  private drawTail(
    lane: number,
    n: { time: number; end: number; hit: boolean; missed: boolean; dropped: boolean; held: number },
    time: number,
    look: number,
    star: boolean,
    held: boolean,
  ): void {
    const ctx = this.ctx;
    let d0 = (n.time - time) / look;
    const d1 = Math.min(1, (n.end - time) / look);
    if (held) d0 = 0;
    else if (n.dropped) d0 = (n.held - time) / look;
    else if (n.hit) return; // finished
    if (d1 <= Math.max(d0, -0.14)) return;
    d0 = Math.max(d0, -0.14);
    const dead = n.missed || n.dropped;
    const color = dead ? '#555566' : star ? STAR_BLUE : LANE_COLORS[lane]!;
    const xn = this.laneX(lane);
    const steps = 18;
    const width = held ? 0.075 : 0.055;
    const left: { x: number; y: number }[] = [];
    const right: { x: number; y: number }[] = [];
    for (let k = 0; k <= steps; k++) {
      const dd = lerp(d0, d1, k / steps);
      const wob = held ? Math.sin(dd * 40 - time * 30) * 0.018 : 0;
      left.push(this.project(dd, xn - width + wob));
      right.push(this.project(dd, xn + width + wob));
    }
    ctx.save();
    ctx.fillStyle = rgba(color, dead ? 0.5 : 0.85);
    ctx.beginPath();
    left.forEach((p, k) => (k === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    for (let k = right.length - 1; k >= 0; k--) ctx.lineTo(right[k]!.x, right[k]!.y);
    ctx.closePath();
    ctx.fill();
    if (held) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.beginPath();
      left.forEach((p, k) => {
        const q = right[k]!;
        const x = lerp(p.x, q.x, 0.38);
        if (k === 0) ctx.moveTo(x, p.y);
        else ctx.lineTo(x, p.y);
      });
      for (let k = right.length - 1; k >= 0; k--) ctx.lineTo(lerp(left[k]!.x, right[k]!.x, 0.62), right[k]!.y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawGem(lane: number, dd: number, isStar: boolean, starActive: boolean, missed: boolean): void {
    const ctx = this.ctx;
    const p = this.project(dd, this.laneX(lane));
    const rx = 0.155 * this.hw * p.s;
    const ry = rx * 0.52;
    const fade = clamp((1.02 - dd) / 0.18) * (missed ? 0.35 : 1);
    const color = starActive ? STAR_BLUE : LANE_COLORS[lane]!;
    ctx.globalAlpha = fade;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + ry * 0.45, rx * 1.02, ry * 1.05, 0, 0, Math.PI * 2);
    ctx.fill();
    if (isStar) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(1, 0.55);
      ctx.fillStyle = 'rgba(255,255,255,0.3)';
      this.starPath(rx * 1.45);
      ctx.fill();
      ctx.fillStyle = color;
      this.starPath(rx * 1.25);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      this.starPath(rx * 0.6);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.fillStyle = missed ? '#3a3a44' : color;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = Math.max(1, 2 * p.s);
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.stroke();
      ctx.fillStyle = '#f4f4f8';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y - ry * 0.18, rx * 0.55, ry * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.ellipse(p.x - rx * 0.35, p.y - ry * 0.45, rx * 0.18, ry * 0.18, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private starPath(r: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 === 0 ? r : r * 0.45;
      if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
      else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
  }

  private drawFrets(game: Game | null, time: number, keyLabels: boolean): void {
    const ctx = this.ctx;
    for (let lane = 0; lane < LANES; lane++) {
      const { x, y } = this.fretPos(lane);
      const rx = 0.16 * this.hw;
      const ry = rx * 0.5;
      const pressed = game ? game.pressed[lane] || game.botPressedUntil[lane]! > time : false;
      const color = LANE_COLORS[lane]!;
      const flash = this.flash[lane]!;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.beginPath();
      ctx.ellipse(x, y + ry * 0.35, rx * 1.08, ry * 1.1, 0, 0, Math.PI * 2);
      ctx.fill();
      const glowAlpha = pressed ? 0.75 : 0.15 + flash * 0.7;
      if (glowAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = glowAlpha;
        ctx.drawImage(this.glows.get(color)!, x - rx * 1.5, y - rx * 0.9, rx * 3, rx * 1.8);
        ctx.restore();
      }
      ctx.save();
      ctx.lineWidth = Math.max(3, rx * 0.16);
      ctx.strokeStyle = color;
      ctx.fillStyle = pressed ? rgba(color, 0.85) : rgba(color, 0.12 + flash * 0.5);
      ctx.beginPath();
      ctx.ellipse(x, y + (pressed ? 2 : 0), rx * (pressed ? 0.9 : 1), ry * (pressed ? 0.9 : 1), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pressed ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.25)';
      ctx.beginPath();
      ctx.ellipse(x, y - ry * 0.1, rx * 0.35, ry * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
      if (keyLabels) {
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.font = `700 ${Math.round(rx * 0.42)}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(LANE_KEYS[lane]!, x, y + ry * 1.35);
      }
      this.flash[lane] = Math.max(0, flash - 0.08);
    }
  }

  private drawParticles(dt: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.life -= dt;
      if (p.life <= 0) continue;
      alive.push(p);
      const t = 1 - p.life / p.max; // 0 at birth
      if (p.kind === 'flame') {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy *= 1 - dt * 1.5;
        const color = p.color || (t < 0.15 ? '#fff6c8' : t < 0.35 ? '#ffd23c' : t < 0.6 ? '#ff8a1c' : '#ff3a14');
        const size = p.size * (1 - t * 0.6);
        ctx.globalAlpha = clamp(1 - t) * 0.9;
        ctx.drawImage(this.glows.get(color)!, p.x - size, p.y - size, size * 2, size * 2);
      } else if (p.kind === 'spark') {
        p.vy += 1100 * dt * (this.hw / 300);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        ctx.globalAlpha = clamp(1 - t);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.025, p.y - p.vy * 0.025);
        ctx.stroke();
      } else {
        const r = p.size * (1 + t * 0.9);
        ctx.globalAlpha = clamp(1 - t);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 4 * (1 - t) + 1;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, r, r * 0.5, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    this.particles = alive.length > 1500 ? alive.slice(-1500) : alive;
    ctx.restore();
  }

  private text(s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', glow = 0): void {
    const ctx = this.ctx;
    ctx.font = `900 italic ${Math.round(size)}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    if (glow > 0) {
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
    }
    ctx.lineWidth = Math.max(2, size * 0.12);
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(s, x, y);
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
    if (glow > 0) ctx.restore();
  }

  private drawHud(game: Game, hud: Hud, dt: number, pulse: number): void {
    const ctx = this.ctx;
    const narrow = this.w < 760;
    const u = narrow ? Math.min(1, this.w / 420) : Math.min(1.25, this.h / 760);
    const pad = 14 * u;
    const top = narrow ? 30 : 0; // below the badge on phones

    // Song, progress, score.
    this.text(hud.title.toUpperCase(), pad, top + pad + 16 * u, 14 * u, '#ffffffcc');
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    const barW = Math.min(220 * u, this.w * 0.34);
    ctx.fillRect(pad, top + pad + 23 * u, barW, 4 * u);
    ctx.fillStyle = '#ff2bd6';
    ctx.fillRect(pad, top + pad + 23 * u, barW * clamp(hud.progress), 4 * u);
    this.text(`${hud.difficulty.toUpperCase()}${hud.demo ? ' · BOT' : ''}`, pad + barW + 8 * u, top + pad + 28 * u, 11 * u, hud.demo ? '#46e6ff' : '#ffb43c');
    const y = top + pad + 66 * u;
    this.text(Math.round(game.score).toLocaleString('en-US'), pad, y, 34 * u, '#ffffff');
    const acc = `${(game.accuracy * 100).toFixed(1)}%`;
    this.text(acc, pad, y + 22 * u, 14 * u, '#ffffffaa');
    if (hud.botScore !== null) {
      const diff = Math.round(game.score - hud.botScore);
      this.text(`BOT ${Math.round(hud.botScore).toLocaleString('en-US')}`, pad, y + 44 * u, 14 * u, '#46e6ff');
      this.text(`${diff >= 0 ? '+' : '−'}${Math.abs(diff).toLocaleString('en-US')}`, pad, y + 64 * u, 16 * u, diff >= 0 ? '#5dff8a' : '#ff5470');
    }

    // Multiplier and streak, beside the highway on wide screens, top right on narrow ones.
    const side = this.w / 2 - this.hw * 1.1;
    const wide = side > 190 * u;
    const radius = (wide ? 36 : 28) * u;
    const mx = wide ? this.cx - this.hw * 1.12 - 70 * u : this.w - pad - radius;
    const my = wide ? this.strumY - 60 * u : top + pad + 46 * u;
    const mult = game.multiplier;
    const multColor = game.starActive ? STAR_BLUE : ['#ffffff', '#ffb43c', '#5dff8a', '#c77dff'][Math.min(4, mult) - 1]!;
    ctx.save();
    ctx.fillStyle = 'rgba(8,4,16,0.85)';
    ctx.beginPath();
    ctx.arc(mx, my, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 6 * u;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.stroke();
    const toNext = Math.min(4, 1 + Math.floor(game.combo / 10)) >= 4 ? 1 : (game.combo % 10) / 10;
    ctx.strokeStyle = multColor;
    ctx.beginPath();
    ctx.arc(mx, my, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * toNext);
    ctx.stroke();
    ctx.restore();
    this.text(`×${mult}`, mx, my + radius * 0.3, radius * 0.83, multColor, 'center');
    this.text(`${game.combo}`, mx, my + radius + 24 * u, 22 * u, '#ffffff', 'center');
    this.text('STREAK', mx, my + radius + 38 * u, 10 * u, '#ffffff99', 'center');

    // Rock meter and Star Power.
    const rr = (wide ? 52 : 38) * u;
    const rx = wide ? this.cx + this.hw * 1.12 + 75 * u : mx - radius - rr - 22 * u;
    const ry = wide ? this.strumY - 40 * u : my + 10 * u;
    ctx.save();
    ctx.lineWidth = 12 * u;
    const zones: [number, number, string][] = [
      [0, 0.33, '#ff2a48'],
      [0.33, 0.66, '#ffe02a'],
      [0.66, 1, '#22f56a'],
    ];
    for (const [a, b, c] of zones) {
      ctx.strokeStyle = rgba(c, 0.85);
      ctx.beginPath();
      ctx.arc(rx, ry, rr, Math.PI + a * Math.PI, Math.PI + b * Math.PI);
      ctx.stroke();
    }
    const angle = Math.PI + clamp(game.rock) * Math.PI;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4 * u;
    ctx.beginPath();
    ctx.moveTo(rx, ry);
    ctx.lineTo(rx + Math.cos(angle) * rr * 1.05, ry + Math.sin(angle) * rr * 1.05);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(rx, ry, 5 * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    this.text('ROCK', rx, ry + 18 * u, 12 * u, game.rock < 0.33 ? '#ff2a48' : '#ffffffcc', 'center');
    const sw = rr * 2;
    const sy = ry + 30 * u;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(rx - sw / 2, sy, sw, 9 * u);
    ctx.save();
    ctx.fillStyle = STAR_BLUE;
    if (game.star >= 0.5) ctx.globalAlpha = 0.7 + 0.3 * pulse;
    ctx.fillRect(rx - sw / 2, sy, sw * clamp(game.star), 9 * u);
    ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(rx - 1, sy, 2, 9 * u);
    const spLabel = game.starActive ? 'STAR POWER!' : game.star >= 0.5 ? (hud.keyLabels ? 'READY · SPACE' : 'READY · TAP ⚡') : 'STAR POWER';
    this.text(spLabel, rx, sy + 24 * u, 10 * u, game.star >= 0.5 ? STAR_BLUE : '#ffffff88', 'center');

    // Judgement popup and banners.
    if (this.popup) {
      const p = this.popup;
      p.life -= dt;
      const t = 1 - p.life / p.max;
      const scale = t < 0.15 ? lerp(1.4, 1, t / 0.15) : 1;
      ctx.globalAlpha = clamp(p.life / (p.max * 0.5));
      this.text(p.text, this.cx, this.strumY - this.hw * 0.5 - t * 12, 26 * u * scale, p.color, 'center', 12);
      ctx.globalAlpha = 1;
      if (p.life <= 0) this.popup = null;
    }
    if (this.banner) {
      const b = this.banner;
      b.life -= dt;
      const t = 1 - b.life / b.max;
      const scale = t < 0.1 ? lerp(1.6, 1, t / 0.1) : 1;
      ctx.globalAlpha = clamp(b.life / 0.4);
      this.text(b.text, this.cx, this.topY + (this.strumY - this.topY) * 0.32, 34 * u * scale, b.color, 'center', 18);
      ctx.globalAlpha = 1;
      if (b.life <= 0) this.banner = null;
    }
    if (hud.demo) {
      ctx.globalAlpha = 0.6 + 0.4 * pulse;
      this.text('▶ BOT IS SHREDDING', this.cx, this.topY - 14 * u, 16 * u, '#46e6ff', 'center');
      ctx.globalAlpha = 1;
    }
  }
}
