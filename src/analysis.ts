// Offline audio analysis, in the browser: onset strength per frequency band, a tonal "pitch" estimate,
// loudness, and a constant-tempo beat grid fitted to the onsets. The chart generator builds notes from this.

import type { Song } from './songs';

export interface Analysis {
  duration: number;
  fps: number; // analysis frames per second
  onset: Float32Array; // combined onset strength, roughly 0..1.5
  low: Float32Array; // kick / bass onsets, 0..~1.5
  high: Float32Array; // snare / cymbal onsets, 0..~1.5
  guitar: Float32Array; // onsets in the guitar range (150..2000 Hz), 0..~1.5
  energy: Float32Array; // loudness, 0..1
  tone: Float32Array; // sustained mid-band level, 0..~1.2 (for long notes)
  pitch: Float32Array; // log2 of the spectral centroid of 150..2500 Hz
  period: number; // seconds per beat
  firstBeat: number; // time of beat 0 in seconds, 0 <= firstBeat < period
  downbeat: number; // beat index (mod beatsPerBar) that starts a bar
}

class FFT {
  private rev: Uint32Array;
  private cos: Float32Array;
  private sin: Float32Array;
  constructor(private n: number) {
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }
  transform(re: Float32Array, im: Float32Array): void {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i]!;
      if (j > i) {
        const tr = re[i]!;
        re[i] = re[j]!;
        re[j] = tr;
        const ti = im[i]!;
        im[i] = im[j]!;
        im[j] = ti;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const c = this.cos[j * step]!;
          const s = this.sin[j * step]!;
          const a = i + j;
          const b = a + half;
          const br = re[b]!;
          const bi = im[b]!;
          const tr = br * c + bi * s;
          const ti = bi * c - br * s;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
  }
}

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function percentile(values: Float32Array, p: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 1;
}

function movingAverage(values: Float32Array, radius: number): Float32Array {
  const out = new Float32Array(values.length);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < Math.min(radius, values.length); i++) {
    sum += values[i]!;
    count++;
  }
  for (let i = 0; i < values.length; i++) {
    const add = i + radius;
    if (add < values.length) {
      sum += values[add]!;
      count++;
    }
    const drop = i - radius - 1;
    if (drop >= 0) {
      sum -= values[drop]!;
      count--;
    }
    out[i] = sum / count;
  }
  return out;
}

/** Onset curve with its local average removed, scaled so that strong hits are about 1. */
function adaptive(flux: Float32Array, fps: number): Float32Array {
  const mean = movingAverage(flux, Math.round(fps * 0.25));
  const out = new Float32Array(flux.length);
  for (let i = 0; i < flux.length; i++) out[i] = Math.max(0, flux[i]! - mean[i]! * 1.1);
  const scale = percentile(out, 0.985) || 1;
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1.5, out[i]! / scale);
  return out;
}

export function sampleAt(curve: Float32Array, fps: number, time: number): number {
  const x = time * fps;
  const i = Math.floor(x);
  if (i < 0 || i >= curve.length - 1) return 0;
  const f = x - i;
  return curve[i]! * (1 - f) + curve[i + 1]! * f;
}

export function peakNear(curve: Float32Array, fps: number, time: number, radius: number): number {
  const a = Math.max(0, Math.floor((time - radius) * fps));
  const b = Math.min(curve.length - 1, Math.ceil((time + radius) * fps));
  let best = 0;
  for (let i = a; i <= b; i++) if (curve[i]! > best) best = curve[i]!;
  return best;
}

export async function analyze(buffer: AudioBuffer, song: Song, progress: (p: number) => void): Promise<Analysis> {
  // Mono, decimated to about 22 kHz.
  const factor = Math.max(1, Math.round(buffer.sampleRate / 22050));
  const sr = buffer.sampleRate / factor;
  const length = Math.floor(buffer.length / factor);
  const mono = new Float32Array(length);
  const channels = buffer.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    const gain = 1 / (factor * channels);
    for (let i = 0; i < length; i++) {
      let s = 0;
      const o = i * factor;
      for (let k = 0; k < factor; k++) s += data[o + k]!;
      mono[i]! += s * gain;
    }
  }

  const N = 1024;
  const hop = Math.round(sr / 100);
  const fps = sr / hop;
  const frames = Math.max(1, Math.floor(length / hop));
  const binHz = sr / N;
  const bin = (hz: number): number => Math.max(1, Math.min(N / 2 - 1, Math.round(hz / binHz)));
  const bands = [
    [bin(30), bin(150)], // kick, bass
    [bin(150), bin(500)], // low guitar
    [bin(500), bin(2000)], // guitar, lead
    [bin(2000), bin(9000)], // snare, cymbals
  ] as const;
  const [pitchLo, pitchHi] = [bin(150), bin(2500)];

  const window = new Float32Array(N);
  for (let i = 0; i < N; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const fft = new FFT(N);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  let prev = new Float32Array(N / 2);
  let cur = new Float32Array(N / 2);

  const flux = bands.map(() => new Float32Array(frames));
  const energy = new Float32Array(frames);
  const tone = new Float32Array(frames);
  const pitch = new Float32Array(frames);

  for (let f = 0; f < frames; f++) {
    // Frame f is centred on time f / fps.
    const o = f * hop - N / 2;
    for (let i = 0; i < N; i++) {
      re[i] = (mono[o + i] ?? 0) * window[i]!;
      im[i] = 0;
    }
    fft.transform(re, im);
    let total = 0;
    let wsum = 0;
    let psum = 0;
    for (let k = 1; k < N / 2; k++) {
      const mag = Math.hypot(re[k]!, im[k]!);
      cur[k] = Math.log1p(mag * 20);
      total += mag * mag;
      if (k >= pitchLo && k <= pitchHi) {
        const w = mag * mag;
        wsum += w;
        psum += w * Math.log2(k * binHz);
      }
    }
    energy[f] = Math.sqrt(total);
    pitch[f] = wsum > 0 ? psum / wsum : 8;
    for (let b = 0; b < bands.length; b++) {
      const [lo, hi] = bands[b]!;
      let sum = 0;
      let level = 0;
      for (let k = lo; k <= hi; k++) {
        sum += Math.max(0, cur[k]! - prev[k]!);
        level += cur[k]!;
      }
      flux[b]![f] = sum / (hi - lo + 1);
      if (b === 1 || b === 2) tone[f]! += level / (hi - lo + 1);
    }
    [prev, cur] = [cur, prev];
    if (f % 1500 === 0) {
      progress((f / frames) * 0.8);
      await yieldToUi();
    }
  }

  const [low, lowMid, mid, high] = flux.map((curve) => adaptive(curve, fps)) as [
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
  ];
  const guitar = new Float32Array(frames);
  for (let i = 0; i < frames; i++) guitar[i] = Math.max(lowMid[i]!, mid[i]!);
  const onset = new Float32Array(frames);
  for (let i = 0; i < frames; i++) onset[i] = 0.34 * low[i]! + 0.22 * lowMid[i]! + 0.2 * mid[i]! + 0.24 * high[i]!;
  const onsetScale = percentile(onset, 0.985) || 1;
  for (let i = 0; i < frames; i++) onset[i] = Math.min(1.5, onset[i]! / onsetScale);

  const energySmooth = movingAverage(energy, Math.round(fps * 0.08));
  const energyMax = percentile(energySmooth, 0.995) || 1;
  for (let i = 0; i < frames; i++) energySmooth[i] = Math.min(1, energySmooth[i]! / energyMax);
  const toneSmooth = movingAverage(tone, Math.round(fps * 0.05));
  const toneMax = percentile(toneSmooth, 0.97) || 1;
  for (let i = 0; i < frames; i++) toneSmooth[i] = toneSmooth[i]! / toneMax;
  progress(0.85);
  await yieldToUi();

  // Beat grid: constant tempo near the catalog bpm; search period and phase that line up best with onsets.
  const peaks = new Float32Array(frames);
  for (let i = 0; i < frames; i++) peaks[i] = Math.max(onset[i - 1] ?? 0, onset[i]!, onset[i + 1] ?? 0);
  const score = (period: number, phase: number): number => {
    let s = 0;
    for (let x = phase; x < frames - 1; x += period) {
      const i = Math.floor(x);
      const f = x - i;
      s += peaks[i]! * (1 - f) + peaks[i + 1]! * f;
      const h = x + period / 2;
      const j = Math.floor(h);
      if (j < frames - 1) s += 0.4 * (peaks[j]! * (1 - (h - j)) + peaks[j + 1]! * (h - j));
    }
    return s;
  };
  const expected = (fps * 60) / song.bpm;
  let best = { period: expected, phase: 0, score: -1 };
  for (let r = 0.985; r <= 1.015; r += 0.0005) {
    const period = expected * r;
    for (let phase = 0; phase < period; phase += 0.5) {
      const s = score(period, phase);
      if (s > best.score) best = { period, phase, score: s };
    }
  }
  progress(0.95);
  await yieldToUi();
  // Refine.
  const coarse = best;
  for (let r = -0.0006; r <= 0.0006; r += 0.00005) {
    const period = coarse.period * (1 + r);
    for (let d = -0.6; d <= 0.6; d += 0.1) {
      const phase = coarse.phase + d;
      if (phase < 0) continue;
      const s = score(period, phase);
      if (s > best.score) best = { period, phase, score: s };
    }
  }
  const period = best.period / fps;
  const firstBeat = best.phase / fps;

  // Downbeat: the beat position in the bar with the strongest kicks.
  const bpb = song.beatsPerBar;
  const sums = new Array<number>(bpb).fill(0);
  for (let k = 0; firstBeat + k * period < buffer.duration; k++) {
    sums[k % bpb]! += peakNear(low, fps, firstBeat + k * period, 0.03);
  }
  let downbeat = 0;
  for (let r = 1; r < bpb; r++) if (sums[r]! > sums[downbeat]!) downbeat = r;
  progress(1);

  return {
    duration: buffer.duration,
    fps,
    onset,
    low,
    high,
    guitar,
    energy: energySmooth,
    tone: toneSmooth,
    pitch,
    period,
    firstBeat,
    downbeat,
  };
}
