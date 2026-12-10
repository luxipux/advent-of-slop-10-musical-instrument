// Fretfire: screens, input, the game loop, and the bot demo.

import { analyze, type Analysis } from './analysis';
import { MissingAudio, SongPlayer } from './audio';
import { buildChart, type Chart, DIFFICULTIES, type Difficulty } from './chart';
import { botTimeline, Game, LANES } from './game';
import { Renderer } from './render';
import { DEMO_SONG, SONGS, type Song } from './songs';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('stage');
const renderer = new Renderer(canvas);
const touchOnly = window.matchMedia('(pointer: coarse)').matches;

// ---- Settings, remembered per browser when storage works ----
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`fretfire.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`fretfire.${key}`, value);
    } catch {
      // private mode
    }
  },
};

let selectedSong: Song = SONGS.find((s) => s.id === store.get('song')) ?? SONGS[0]!;
let selectedDiff: Difficulty = (DIFFICULTIES as string[]).includes(store.get('diff') ?? '')
  ? (store.get('diff') as Difficulty)
  : 'Medium';
let offsetMs = Number(store.get('offset') ?? 0) || 0;
renderer.speed = Number(store.get('speed') ?? 1) || 1;

let player: SongPlayer | null = null;
const getPlayer = (): SongPlayer => {
  player ??= new SongPlayer();
  player.offset = offsetMs / 1000;
  return player;
};

// ---- Menu ----
const songsEl = $('songs');
const diffsEl = $('diffs');
const DIFF_COLORS: Record<Difficulty, string> = { Easy: '#22f56a', Medium: '#ffe02a', Hard: '#ff8a1c', Expert: '#ff2a48' };

function renderMenu(): void {
  songsEl.replaceChildren(
    ...SONGS.map((song) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'song';
      b.setAttribute('aria-pressed', String(song === selectedSong));
      b.innerHTML = `<b></b><span class="tier"></span><small></small>`;
      b.querySelector('b')!.textContent = song.title;
      b.querySelector('.tier')!.textContent = song.tier;
      b.querySelector('small')!.textContent = `${song.artist} · ${song.bpm} BPM${song.beatsPerBar === 3 ? ' · 3/4' : ''}`;
      b.addEventListener('click', () => {
        selectedSong = song;
        store.set('song', song.id);
        renderMenu();
      });
      return b;
    }),
  );
  diffsEl.replaceChildren(
    ...DIFFICULTIES.map((d) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'diff';
      b.style.setProperty('--d', DIFF_COLORS[d]);
      b.textContent = d;
      b.setAttribute('aria-pressed', String(d === selectedDiff));
      b.addEventListener('click', () => {
        selectedDiff = d;
        store.set('diff', d);
        renderMenu();
      });
      return b;
    }),
  );
}
renderMenu();

$('credits').innerHTML =
  'Music by <a href="https://incompetech.com" target="_blank" rel="noopener">Kevin MacLeod (incompetech.com)</a>, ' +
  '“Burn The World Waltz” featuring Alexander Nakarada. Licensed under ' +
  '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>.';

const offsetInput = $<HTMLInputElement>('offset');
const speedInput = $<HTMLInputElement>('speed');
offsetInput.value = String(offsetMs);
speedInput.value = String(renderer.speed);
const showSettings = (): void => {
  $('offsetVal').textContent = `${offsetMs > 0 ? '+' : ''}${offsetMs} ms`;
  $('speedVal').textContent = `${renderer.speed.toFixed(1)}×`;
};
showSettings();
offsetInput.addEventListener('input', () => {
  offsetMs = Number(offsetInput.value);
  store.set('offset', String(offsetMs));
  if (player) player.offset = offsetMs / 1000;
  showSettings();
});
speedInput.addEventListener('input', () => {
  renderer.speed = Number(speedInput.value);
  store.set('speed', String(renderer.speed));
  showSettings();
});

// ---- Screens ----
const screens = ['menu', 'loading', 'pause', 'results', 'error'] as const;
type Screen = (typeof screens)[number] | null;
function show(screen: Screen): void {
  for (const s of screens) $(s).hidden = s !== screen;
}

// ---- Loading and analysis, cached per song ----
const prepared = new Map<string, { buffer: AudioBuffer; analysis: Analysis }>();
const charts = new Map<string, Chart>();

async function prepare(song: Song): Promise<{ buffer: AudioBuffer; analysis: Analysis }> {
  const cached = prepared.get(song.id);
  if (cached) return cached;
  show('loading');
  $('loadingTitle').textContent = song.title;
  $('loadingText').textContent = 'Loading the track…';
  const bar = $('loadingBar');
  bar.style.width = '5%';
  const buffer = await getPlayer().load(`./audio/${song.file}`);
  $('loadingText').textContent = 'Listening for every kick, snare and riff…';
  const analysis = await analyze(buffer, song, (p) => {
    bar.style.width = `${10 + p * 90}%`;
  });
  const result = { buffer, analysis };
  prepared.set(song.id, result);
  return result;
}

function chartFor(song: Song, difficulty: Difficulty, analysis: Analysis): Chart {
  const key = `${song.id}/${difficulty}`;
  let chart = charts.get(key);
  if (!chart) {
    chart = buildChart(analysis, song, difficulty);
    charts.set(key, chart);
  }
  return chart;
}

// ---- Sessions ----
type Mode = 'play' | 'demo' | 'versus';
interface Session {
  song: Song;
  difficulty: Difficulty;
  mode: Mode;
  chart: Chart;
  game: Game;
  buffer: AudioBuffer;
  bot: ReturnType<typeof botTimeline> | null;
  state: 'playing' | 'paused' | 'failing' | 'over';
  ended: boolean;
}
let session: Session | null = null;
let lastDemoScore = 0;
const LEAD_IN = 2.2;

async function start(song: Song, difficulty: Difficulty, mode: Mode): Promise<void> {
  const p = getPlayer();
  void p.ctx.resume(); // inside the click, so mobile browsers allow sound
  try {
    const { buffer, analysis } = await prepare(song);
    const chart = chartFor(song, difficulty, analysis);
    const bot = mode === 'versus' ? botTimeline(chart) : null;
    session = { song, difficulty, mode, chart, game: new Game(chart, mode === 'demo'), buffer, bot, state: 'playing', ended: false };
    const current = session;
    p.onEnded = () => {
      current.ended = true;
    };
    await p.start(buffer, LEAD_IN);
    show(null);
    $('pauseBtn').hidden = false;
    $('skipBtn').hidden = mode !== 'demo';
    $('spBtn').hidden = true;
  } catch (error) {
    console.error(error);
    $('errorText').textContent =
      error instanceof MissingAudio
        ? `The track “${song.title}” could not be loaded (${error.message}). The mp3 belongs in public/audio/${song.file}.`
        : `Something went wrong: ${String(error)}`;
    show('error');
  }
}

function hideHudButtons(): void {
  $('pauseBtn').hidden = true;
  $('spBtn').hidden = true;
  $('skipBtn').hidden = true;
}

function toMenu(): void {
  player?.stop();
  session = null;
  hideHudButtons();
  renderMenu();
  show('menu');
}

async function pause(): Promise<void> {
  if (!session || session.state !== 'playing' || !player) return;
  session.state = 'paused';
  await player.pause();
  for (let lane = 0; lane < LANES; lane++) session.game.release(lane, player.time());
  show('pause');
}

async function resume(): Promise<void> {
  if (!session || session.state !== 'paused' || !player) return;
  show(null);
  await player.resume();
  session.state = 'playing';
}

function finish(): void {
  if (!session || session.state === 'over') return;
  const s = session;
  s.state = 'over';
  // Settle the rest of the chart: a skipped demo is played to the end, and anything left over counts as missed.
  const from = player && s.mode === 'demo' ? Math.max(0, player.time()) : s.chart.duration;
  for (let t = from; t < s.chart.duration + 5; t += 1 / 60) s.game.update(t);
  s.game.update(s.chart.duration + 5);
  s.game.events.length = 0;
  player?.stop();
  hideHudButtons();
  const g = s.game;
  if (s.mode === 'demo') lastDemoScore = Math.round(g.score);
  const stars = g.stars;
  const panel = $('resultsPanel');
  const title = s.mode === 'demo' ? 'The bot is done shredding' : g.failed ? 'Song failed' : g.misses === 0 ? 'Full combo!' : 'Song complete';
  const err = g.averageError === null ? null : Math.round(g.averageError * 1000);
  panel.innerHTML = `
    <h2></h2>
    <p class="hint" id="rSong"></p>
    <div class="stars">${[0, 1, 2, 3, 4].map((i) => `<span class="${i < stars ? 'on' : ''}">★</span>`).join('')}</div>
    <div class="bigscore">${Math.round(g.score).toLocaleString('en-US')}</div>
    <div class="stats">
      <span>Accuracy</span><span>${(g.accuracy * 100).toFixed(1)}%</span>
      <span>Notes hit</span><span>${g.perfect + g.goodHits} / ${g.total}</span>
      <span>Perfect</span><span>${g.perfect}</span>
      <span>Good</span><span>${g.goodHits}</span>
      <span>Miss</span><span>${g.misses}</span>
      <span>Best streak</span><span>${g.maxCombo}</span>
      ${s.mode === 'demo' ? '' : `<span>Timing</span><span>${err === null ? '–' : err === 0 ? 'spot on' : `${Math.abs(err)} ms ${err > 0 ? 'late' : 'early'}`}</span>`}
    </div>
    <div class="verdict" id="rVerdict"></div>
    <div class="row" id="rButtons"></div>`;
  panel.querySelector('h2')!.textContent = title;
  $('rSong').textContent = `${s.song.title} · ${s.difficulty}`;
  const verdict = $('rVerdict');
  const buttons = $('rButtons');
  const button = (label: string, cls: string, action: () => void): void => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${cls}`;
    b.textContent = label;
    b.addEventListener('click', action);
    buttons.append(b);
  };
  if (s.mode === 'demo') {
    verdict.textContent = 'Your turn: same song, Expert. Beat the bot.';
    verdict.style.color = '#46e6ff';
    button('🔥 Your turn', 'fire', () => void start(s.song, 'Expert', 'versus'));
  } else if (s.mode === 'versus' && s.bot) {
    const won = !g.failed && g.score > s.bot.final;
    verdict.textContent = won
      ? `You beat the bot (${s.bot.final.toLocaleString('en-US')})! Legend.`
      : `Bot: ${s.bot.final.toLocaleString('en-US')}. The machine wins this time.`;
    verdict.style.color = won ? '#5dff8a' : '#ff5470';
    button('Rematch', 'fire', () => void start(s.song, 'Expert', 'versus'));
  } else {
    button('Retry', 'fire', () => void start(s.song, s.difficulty, 'play'));
  }
  button('Menu', '', toMenu);
  show('results');
}

// ---- Input ----
const KEYS: Record<string, number> = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyG: 4,
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  Digit5: 4,
  Numpad1: 0,
  Numpad2: 1,
  Numpad3: 2,
  Numpad4: 3,
  Numpad5: 4,
  F1: 0,
  F2: 1,
  F3: 2,
  F4: 3,
  F5: 4,
};

const playable = (): Session | null =>
  session && session.state === 'playing' && session.mode !== 'demo' && player ? session : null;

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    if (session?.state === 'playing') void pause();
    else if (session?.state === 'paused') void resume();
    return;
  }
  const s = playable();
  if (!s) return;
  const lane = KEYS[e.code];
  if (lane !== undefined) {
    e.preventDefault();
    if (!e.repeat) s.game.press(lane, player!.time());
  } else if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    e.preventDefault();
    s.game.activateStar();
  }
});
window.addEventListener('keyup', (e) => {
  const lane = KEYS[e.code];
  const s = playable();
  if (lane !== undefined && s) s.game.release(lane, player!.time());
});

const pointerLanes = new Map<number, number>();
canvas.addEventListener('pointerdown', (e) => {
  const s = playable();
  if (!s) return;
  e.preventDefault();
  const lane = renderer.laneAt(e.clientX, e.clientY);
  if (lane < 0) {
    if (e.clientY < renderer.h * 0.45) s.game.activateStar();
    return;
  }
  canvas.setPointerCapture(e.pointerId);
  pointerLanes.set(e.pointerId, lane);
  s.game.press(lane, player!.time());
});
canvas.addEventListener('pointermove', (e) => {
  const s = playable();
  const old = pointerLanes.get(e.pointerId);
  if (!s || old === undefined) return;
  const lane = renderer.laneAt(e.clientX, e.clientY);
  if (lane >= 0 && lane !== old) {
    s.game.release(old, player!.time());
    pointerLanes.set(e.pointerId, lane);
    s.game.press(lane, player!.time());
  }
});
const pointerEnd = (e: PointerEvent): void => {
  const lane = pointerLanes.get(e.pointerId);
  if (lane === undefined) return;
  pointerLanes.delete(e.pointerId);
  const s = playable();
  if (s && ![...pointerLanes.values()].includes(lane)) s.game.release(lane, player!.time());
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', pointerEnd);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

$('demoBtn').addEventListener('click', () => {
  const song = SONGS.find((s) => s.id === DEMO_SONG)!;
  void start(song, 'Expert', 'demo');
});
$('playBtn').addEventListener('click', () => void start(selectedSong, selectedDiff, 'play'));
$('resumeBtn').addEventListener('click', () => void resume());
$('restartBtn').addEventListener('click', () => {
  if (session) void start(session.song, session.difficulty, session.mode);
});
$('quitBtn').addEventListener('click', toMenu);
$('errorBtn').addEventListener('click', toMenu);
$('pauseBtn').addEventListener('click', () => void pause());
$('spBtn').addEventListener('click', () => playable()?.game.activateStar());
$('skipBtn').addEventListener('click', finish);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void pause();
});

// ---- Game loop ----
let last = performance.now();
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const s = session;
  if (s && player && s.state !== 'over') {
    const t = player.time();
    if (s.state === 'playing' || s.state === 'failing') s.game.update(t);
    renderer.consume(s.game.events, s.game);
    if (s.state === 'playing' && s.game.failed) {
      s.state = 'failing';
      player.fadeOut(1.4);
      setTimeout(finish, 1500);
    }
    if (s.state === 'playing' && (s.ended || t > s.chart.duration + 0.5)) finish();
    $('spBtn').hidden = !(touchOnly && s.mode !== 'demo' && s.state === 'playing' && s.game.star >= 0.5 && !s.game.starActive);
    const botScore = s.bot ? (s.bot.scores[Math.max(0, Math.min(s.bot.scores.length - 1, Math.floor(t / s.bot.step)))] ?? 0) : null;
    renderer.draw(s.game, s.chart, t, {
      title: s.song.title,
      artist: s.song.artist,
      difficulty: s.difficulty,
      progress: t / s.chart.duration,
      demo: s.mode === 'demo',
      botScore,
      keyLabels: !touchOnly,
    }, dt);
  } else {
    renderer.draw(null, null, now / 1000, null, dt);
  }
}
requestAnimationFrame(frame);

// For automated checks and screenshots.
Object.assign(window, { fretfire: { get session() { return session; }, lastDemoScore: () => lastDemoScore } });
