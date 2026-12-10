// The three tracks. All by Kevin MacLeod (incompetech.com), licensed CC BY 4.0; see README "Sources".
// bpm is a starting point (from the incompetech catalog, checked against the audio); the exact beat period and phase
// are measured from the audio itself, within 1.5% of it.

export interface Song {
  id: string;
  title: string;
  artist: string;
  file: string; // under public/audio/
  bpm: number;
  beatsPerBar: number;
  tier: string;
  /** Scales how many notes the chart generator places: higher is denser. */
  density: number;
  source: string;
}

export const SONGS: Song[] = [
  {
    id: 'metalmania',
    title: 'Metalmania',
    artist: 'Kevin MacLeod',
    file: 'metalmania.mp3',
    bpm: 150,
    beatsPerBar: 4,
    tier: 'Warm-up',
    density: 0.8,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1700023',
  },
  {
    id: 'burn-the-world-waltz',
    title: 'Burn The World Waltz',
    artist: 'Kevin MacLeod feat. Alexander Nakarada',
    file: 'burn-the-world-waltz.mp3',
    bpm: 175, // the incompetech catalog says 177; the audio measures 175.0
    beatsPerBar: 3,
    tier: 'Headbanger',
    density: 0.95,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2100009',
  },
  {
    id: 'summon-the-rawk',
    title: 'Summon the Rawk',
    artist: 'Kevin MacLeod',
    file: 'summon-the-rawk.mp3',
    bpm: 209,
    beatsPerBar: 4,
    tier: 'Through the Fire',
    density: 1.3,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1200050',
  },
];

export const DEMO_SONG = 'summon-the-rawk';
