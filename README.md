# Fretfire

A Guitar Hero-style rhythm game in the browser, made for day 10 of [Advent of AI Slop](https://advent-of-slop.quesma.com/day/10/), "Musical instrument".

**Play:** https://luxipux.github.io/advent-of-slop-10-musical-instrument/

- Five neon lanes (green, red, yellow, blue, orange) on a perspective highway. Play with <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> <kbd>F</kbd> <kbd>G</kbd> or <kbd>1</kbd>–<kbd>5</kbd>, or tap the rings on a phone.
- Three real recorded metal tracks, from a 150 BPM warm-up to a 209 BPM shredder, on Easy, Medium, Hard and Expert.
- Score, streak, ×1–×4 multiplier, Star Power (hit every star gem in a phrase, then <kbd>Space</kbd> or ⚡ for double points), a rock meter that fails you if it empties, Perfect / Good / Miss judging, long notes to hold, and a results screen with stars.
- **Watch the bot play**: the bot plays Summon the Rawk on Expert with every note Perfect. Then "Your turn" lets you play the same chart, with the bot's running score shown beside yours.
- Audio offset slider for latency calibration (the results screen shows your average timing), a note speed slider, and <kbd>Esc</kbd> to pause.

## How the charts follow the music

No hand-made charts. When a song loads, the browser decodes the mp3 and analyses it with its own FFT (`src/analysis.ts`):

1. Onset strength in four bands (kick and bass, low guitar, guitar, snare and cymbals), as spectral flux with the local average removed.
2. A constant-tempo beat grid: period and phase searched near the song's BPM, so they line up best with the onsets. On the three tracks this lands on 150.00, 175.0 and 209.00 BPM, with the phase within about 10 ms.
3. Notes go on that grid (quarters, eighths or sixteenths, by difficulty) where the onsets are strongest, at a density set by the difficulty (`src/chart.ts`). Lanes follow the pitch of the guitar range, ranked against the surrounding few seconds. Chords land on big kick and crash hits, and Expert has triple chords on downbeats. A note becomes a long note while the guitar keeps ringing with no new attack (for songs where the rhythm guitar never stops chugging, "no new attack" is measured against the song's own calmest stretches), and two bars in every eight are Star Power phrases.

The same audio always gives the same chart, so the bot and the player face identical notes.

## Sources

All music is by Kevin MacLeod, from the [incompetech catalog](https://incompetech.com/music/royalty-free/), under the [Creative Commons Attribution 4.0 license](https://creativecommons.org/licenses/by/4.0/). The license was confirmed in the catalog's track data and the [incompetech FAQ](https://incompetech.com/music/royalty-free/faq.html), which says all of his music is offered under CC BY 4.0. The files in `public/audio/` are the incompetech MP3s, renamed. Metalmania (256 kbps) and Summon the Rawk (320 kbps) were re-encoded to 160 kbps to keep each file under 5 MB; Burn The World Waltz was already 160 kbps and is unchanged. Nothing else was edited.

| File | Track | BPM | Source |
| --- | --- | --- | --- |
| `public/audio/metalmania.mp3` | Metalmania (2017) | 150 | [incompetech, ISRC USUAN1700023](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1700023) |
| `public/audio/burn-the-world-waltz.mp3` | Burn The World Waltz (2021), featuring Alexander Nakarada | 175, 3/4 (the catalog says 177; the audio measures 175) | [incompetech, ISRC USUAN2100009](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2100009) |
| `public/audio/summon-the-rawk.mp3` | Summon the Rawk (2012) | 209 | [incompetech, ISRC USUAN1200050](https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1200050) |

Attribution, as the license asks:

> "Metalmania" Kevin MacLeod (incompetech.com)
> Licensed under Creative Commons: By Attribution 4.0
> https://creativecommons.org/licenses/by/4.0/

> "Burn The World Waltz" Kevin MacLeod (incompetech.com), featuring Alexander Nakarada
> Licensed under Creative Commons: By Attribution 4.0
> https://creativecommons.org/licenses/by/4.0/

> "Summon the Rawk" Kevin MacLeod (incompetech.com)
> Licensed under Creative Commons: By Attribution 4.0
> https://creativecommons.org/licenses/by/4.0/

The same credit is on the game's start screen. There are no other external assets: the graphics are drawn in code on a canvas, the fonts are system fonts, and `public/preview.png` is a screenshot of the game.

## How it was made

Built by Claude Opus 5.5 (`claude-opus-5-5`) as an agent in Claude (claude.ai), with a Linux workspace, a shell, headless Chrome for testing, and git. The agent wrote all of the code, checked the track licenses, and tested the bot demo, play, failing, pause, versus mode and the phone layout in headless Chrome before publishing.

Tokens used, as measured for the whole session: 74 requests, 19.56 M cache-read input tokens, 218 k cache-write tokens, 152 uncached input tokens and 136 k output tokens. About half of that is the agent's standing instructions, which are re-read on every step.

## Commands

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build    # typecheck and build to dist/
```

Every push to `main` publishes the site on GitHub Pages (`.github/workflows/pages.yml`).
