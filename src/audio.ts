// Plays a decoded song and gives a smooth song clock: the time of the music the player hears right now.

export class MissingAudio extends Error {}

export class SongPlayer {
  readonly ctx: AudioContext;
  private gain: GainNode;
  private source: AudioBufferSourceNode | null = null;
  private startAt = 0; // context time at which song time 0 is played
  private base: { raw: number; perf: number } | null = null;
  private frozen: number | null = null;
  /** User calibration, seconds: positive when the sound reaches the player late. */
  offset = 0;
  onEnded: (() => void) | null = null;

  constructor() {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
  }

  async load(url: string): Promise<AudioBuffer> {
    const response = await fetch(url);
    if (!response.ok) throw new MissingAudio(`${url}: HTTP ${response.status}`);
    const data = await response.arrayBuffer();
    try {
      return await this.ctx.decodeAudioData(data);
    } catch {
      throw new MissingAudio(`${url}: not playable audio`);
    }
  }

  async start(buffer: AudioBuffer, leadIn: number): Promise<void> {
    this.stop();
    if (this.ctx.state !== 'running') await this.ctx.resume();
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    this.gain.gain.cancelScheduledValues(0);
    this.gain.gain.value = 1;
    this.startAt = this.ctx.currentTime + leadIn;
    source.start(this.startAt);
    source.onended = () => {
      if (this.source === source) this.onEnded?.();
    };
    this.source = source;
    this.base = null;
    this.frozen = null;
  }

  stop(): void {
    if (this.source) {
      const s = this.source;
      this.source = null;
      try {
        s.stop();
      } catch {
        // never started
      }
      s.disconnect();
    }
    this.frozen = null;
  }

  fadeOut(seconds: number): void {
    const now = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueAtTime(this.gain.gain.value, now);
    this.gain.gain.linearRampToValueAtTime(0, now + seconds);
    const s = this.source;
    if (s) s.playbackRate.linearRampToValueAtTime(0.6, now + seconds);
    setTimeout(() => {
      if (this.source === s) this.stop();
    }, seconds * 1000 + 50);
  }

  async pause(): Promise<void> {
    if (this.frozen !== null) return;
    this.frozen = this.rawTime();
    await this.ctx.suspend();
  }

  async resume(): Promise<void> {
    if (this.frozen === null) return;
    await this.ctx.resume();
    this.frozen = null;
    this.base = null;
  }

  get paused(): boolean {
    return this.frozen !== null;
  }

  private rawTime(): number {
    if (this.frozen !== null) return this.frozen;
    const perf = performance.now();
    const ts = typeof this.ctx.getOutputTimestamp === 'function' ? this.ctx.getOutputTimestamp() : null;
    let heard: number;
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      heard = ts.contextTime + (perf - ts.performanceTime) / 1000;
    } else {
      heard = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    }
    return heard - this.startAt;
  }

  /** Song time in seconds, smoothed against the coarse audio clock and shifted by the calibration offset. */
  time(): number {
    if (this.frozen !== null) return this.frozen - this.offset;
    const perf = performance.now();
    const raw = this.rawTime();
    if (this.base === null) this.base = { raw, perf };
    const estimate = this.base.raw + (perf - this.base.perf) / 1000;
    const error = raw - estimate;
    if (Math.abs(error) > 0.04) {
      this.base = { raw, perf };
      return raw - this.offset;
    }
    this.base.raw += error * 0.03;
    return estimate + error * 0.03 - this.offset;
  }
}
