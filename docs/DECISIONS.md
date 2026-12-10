# Resonance — Decisions log

Defaults I picked so I didn't have to ask. Each one can be changed: say the word, or change the setting where
one exists. Items marked **⚑** are the ones most worth a glance.

## Stack and tooling
| # | Decision | Why |
|---|---|---|
| D1 | Electron: **latest stable at scaffold time**, pinned exactly in `package.json` | Newest Chromium codecs and security fixes. better-sqlite3 prebuilt availability is checked at install; a source build works here (VS 2022 + Python 3.12 present). |
| D2 | Node tooling: the installed Node 22 / npm 10 | Already on this machine. |
| D3 | Lists: **TanStack Virtual** (not react-virtuoso) | Headless, works with custom table rows and dnd-kit, tiny. |
| D4 | UI primitives: **Radix UI** + Tailwind, icons **lucide-react** | Accessible menus, dialogs and sliders out of the box; fully custom styling, no stock-looking widgets. |
| D5 | ~~Charts: **Recharts** + a custom SVG heatmap~~ → superseded by D118 (all custom SVG) | Recharts has no heatmap; a custom grid looks better anyway. |
| D6 | Drag and drop: **@dnd-kit** | Works with virtualised lists; keyboard-accessible. |
| D7 | Routing: React Router with **hash history** | Works under `file://` in the packaged app. |
| D8 | IPC validation: **zod** in main | The renderer is untrusted by design. |
| D9 | Thumbnails: **sharp** (N-API, prebuilt), 64 / 256 / 640 px **webp**; palettes via node-vibrant's quantizer on sharp-decoded pixels | Fast, runs in a worker thread, no Electron `nativeImage` needed. |
| D10 | Font: **Inter Variable**, bundled | Works offline; a display optical size for big numbers. |
| D11 | Fuzzy re-rank: **uFuzzy** | Very small and fast on 20k+ strings; handles typos. |

## Architecture
| # | Decision | Why |
|---|---|---|
| D12 | **Workers open their own SQLite connections** (WAL); main keeps the primary one | The brief says "better-sqlite3 in main". Heavy writes in workers keep the main process responsive. |
| D13 | Feature extraction in a **hidden renderer window**, not a Node worker | Node has no AAC decoder. Chromium's `decodeAudioData` handles every target format, and a separate process still keeps the UI unblocked. |
| D14 | The **renderer owns the queue** (shared pure reducer); main persists it | The audio engine is in the renderer; zero IPC latency for skip/seek. |
| D15 | Renderer keeps a **full in-memory library cache** with delta updates | Sorting and filtering 20k rows in memory is instant; one ~3 MB load at startup, streamed in chunks. |
| D16 | Media URLs are `resonance://media/<trackId>`, **never file paths** | The renderer cannot read arbitrary files. |
| D17 | **Soft delete + move detection** for missing files | History, likes and playlist entries survive renames and moves. |
| D18 | Album identity = normalised title + album artist (or **folder path** when there is no album artist) | Avoids merging every "Greatest Hits" into one album. |
| D19 | Artist splitting on `;`, `/`, `feat.`, `ft.`, `featuring` only, **not on `&`, `,` or `x`** | Keeps band names intact ("Simon & Garfunkel", "Crosby, Stills & Nash"). |

## Playback
| # | Decision | Why |
|---|---|---|
| D20 ⚑ | **Near-gapless**: two pre-armed `<audio>` decks, early start on a 25 ms timer, 10 ms micro-crossfade | True sample-accurate gapless in Chromium needs whole-file decoding (~100 MB per track). This gets within a few ms and masks the seam. A "precise gapless" album mode (AudioBuffer) is a possible later addition. |
| D21 | Crossfade **default 0 s** (off); never crossfade consecutive same-album tracks played in order | Albums like live recordings and concept records are meant to flow. |
| D22 | Normalisation **on by default**, mode **Auto** (album gain in album context played in order, track gain otherwise), target **−18 LUFS**, clipping prevention on | Standard ReplayGain 2.0 reference. When tags are missing, loudness is measured by the analysis worker. |
| D23 | EQ: 10 bands (31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz), ±12 dB, presets: Flat, Bass Boost, Bass Reducer, Treble Boost, Vocal, Rock, Pop, Jazz, Classical, Electronic, Hip-Hop, Acoustic, Loudness, Late Night; auto pre-amp = −max boost | Matches what people know from Spotify / Windows. |
| D24 | Volume uses a cubic perceptual curve; seek step ←/→ = **5 s** (Shift = 15 s) | Feels natural. |
| D25 | Media keys via **SMTC/mediaSession**; `globalShortcut` media keys are an **opt-in** fallback | Global registration steals keys from other apps. |
| D26 | **Close button exits** by default (tray icon always present while running); "Close to tray" is a setting | Standard Windows behaviour, least surprising. |
| D27 | ALAC (.m4a lossless) files are indexed but marked **unsupported for playback** | Chromium has no ALAC decoder. Transcoding would need bundled ffmpeg (~80 MB), which seems not worth it for now. |
| D28 | Main window uses `backgroundThrottling: false` | Audio scheduling must keep running when the window is hidden or minimised. |

## Queue and shuffle
| # | Decision | Why |
|---|---|---|
| D29 | Shuffle = artist spread + nested album spread + ±20% jitter + repair pass + freshness pick of 4 candidates | Spotify 2014 + 2025 ideas combined (see RESEARCH §1). |
| D30 | Smart Shuffle inserts one recommendation after every **3 or 4** tracks (random), only for contexts with **≥ 10 tracks** | Matches the ~1-in-3 community observation; tiny contexts would be swamped. |
| D31 | "Play next" goes to the **head** of the priority queue, "Add to queue" to the **tail** | Same as Spotify. |
| D32 | Autoplay **on by default**; it starts a radio from the last 5 played tracks | Brief requires it, with a toggle. |
| D33 | History panel keeps the last **500** played items | Plenty, and cheap to persist. |
| D34 | Player state saved every **5 s**, on pause/track change and on quit | Survives crashes. On restart the track is restored paused. |

## History, stats and recommendations
| # | Decision | Why |
|---|---|---|
| D35 | Counted play at `min(30 s, 50% of duration)` of *heard* time; skip = user moved on before that; early skip < 10 s; completed ≥ 90% or natural end | Brief + Spotify convention; seeking does not count as listening. |
| D36 | Stats windows: 4 weeks = **28 days**, 6 months = **182 days**, all time = full log | Mirrors Spotify's ranges; locally we really have all time. |
| D37 | Streak = consecutive **local** days with ≥ 1 counted play | Simple and understandable. |
| D38 | "Forgotten favourites" = top 10% all-time affinity, no plays in **60+ days** | Same threshold as Repeat Rewind. |
| D39 | Similarity weights: meta 0.30, co-listening 0.35, audio 0.25, online 0.10, **renormalised over available components** | Works offline and during cold start; co-listening dominates once there is history. |
| D40 | Co-listening via **NPMI** first; word2vec-style embeddings deferred until ≥ 5,000 play events | Count-based PMI is more stable on one user's data. |
| D41 | Cold start threshold: **< 20 counted plays** → metadata/audio-only mixes, shown with a note | Brief requirement. |
| D42 | Daily Mixes regenerate at the **first launch of each local day** (seeded by date) | Stable during the day, fresh tomorrow. |
| D43 ⚑ | ~~**essentia.js (AGPL-3.0)** is the default feature extractor~~ **Superseded by D147** (own MIT-compatible extractor, because the app is now distributed as an installer). Original:, behind an interface with an MIT **Meyda** fallback | Best BPM/key quality. AGPL is fine for personal use; switch to the fallback if you ever distribute the app closed-source. |
| D44 | Feature analysis pauses on battery power, runs at low priority, most-played tracks first | Never competes with playback; useful results arrive early. |

## Online
| # | Decision | Why |
|---|---|---|
| D45 ⚑ | Online master switch **ON** by default, and shown clearly in onboarding: LRCLIB lyrics + Cover Art Archive covers on; Last.fm stays off until you paste a key | These sources need no account and only receive artist/title/album/duration. With the switch off the app is fully offline. |
| D46 | One `NetClient` choke point: 8 s timeout, per-host rate limits (MB/CAA 1/s, LRCLIB 1 per 350 ms sequential, Last.fm 2/s), `Retry-After` honoured, cached in `http_cache` | Brief: every call optional, timed out, cached and rate-limited. |
| D47 | Cache TTLs: LRCLIB hit = forever, LRCLIB miss = 7 days, Last.fm similar/tags = 30 days, MusicBrainz = 90 days | Data that rarely changes; misses retried occasionally. |
| D48 | User-Agent: `Resonance/<version> (personal desktop music player)`; a contact URL can be added in Settings; **your email is never sent** | Identifies the app as the APIs ask, with no personal data. |

## Files and safety
| # | Decision | Why |
|---|---|---|
| D49 | **No writes into music folders** except (a) `.lrc` sidecars when "Save lyrics next to files" is enabled (default **off**) and (b) a future Edit Tags dialog with explicit confirmation | Brief: never modify audio files without explicit consent. |
| D50 | Edit Tags is a **stretch goal** after M7 (likely node-taglib-sharp) | Not in the milestone list; the app is read-only until then. |
| D51 | Clear history and Clear cache always show a confirmation dialog | Irreversible. |
| D52 | Pause history (private session) stops logging play events but still updates "Now playing" | Same as Spotify's private session. |

## Design
| # | Decision | Why |
|---|---|---|
| D53 | Dark theme default; light theme available; "follow system" option | Brief. |
| D54 | Dynamic colour via `@property`-registered CSS colour variables with 600 ms transitions; palette colours adjusted to keep **WCAG AA** contrast | Smooth gradient morphs between covers and accessible text. |
| D55 | Visualizer default **on**, subtle bars; off on battery, when reduced motion is preferred, or by setting | Brief. |
| D56 | Shortcuts: Space play/pause · ←/→ seek · Ctrl+←/→ prev/next · Ctrl+↑/↓ volume · M mute · L like · S shuffle · R repeat · Ctrl+K search · F full-screen Now Playing · Ctrl+Shift+M mini-player · ? help sheet · Esc close | Brief + common conventions. |

## Project
| # | Decision | Why |
|---|---|---|
| D57 | Package name `resonance`, appId `app.resonance.player`, product name **Resonance** | Neutral identifiers. |
| D58 | Git repository initialised at M1 start with one commit per milestone | Easy to review and roll back. |

## Made during M1
| # | Decision | Why |
|---|---|---|
| D59 | **Tailwind v4, CSS-first** (`@theme inline` tokens in `styles.css`, `@tailwindcss/vite`); no `tailwind.config` / PostCSS files | v4's native setup; tokens live next to the CSS variables they map to. Base rules sit in `@layer base` so utilities can override them. |
| D60 | **Own palette extractor** (k-means over 48×48 pixels, Vibrant-style swatches) in `shared/core/palette.ts` instead of node-vibrant | No extra dependency, deterministic, unit-tested, runs in the scanner worker while covers are processed. |
| D61 | Renderer keeps the **whole library in memory** (tracks fetched in 5 000-row pages) and **reloads it on change**, coalesced: ≤ every 2 s while scanning, 250 ms otherwise, immediately when a scan ends | Simplest correct model for M1. Measured at 20 000 tracks: full fetch 0.3 s, async, no long tasks; a forced rescan of all 20 000 rows streams in without blocking the UI. M3 switches to fetching only changed rows when FTS search lands. |
| D62 | **M1 search is in-memory** (diacritic-folded, all tokens must match, ranked by match position) | A stop-gap so search works now; replaced by FTS5 + trigram in the main process in M3. |
| D63 | **ALAC files are indexed but marked unplayable** (dimmed, skipped by the player) | Chromium can't decode ALAC. Transcoding needs a bundled decoder; revisit if anyone actually has ALAC files. |
| D64 | Main content uses an **overlay scrollbar** (native bar hidden, custom thumb) | Album colour tints reach the window edge and no 12 px gutter is reserved; Chromium has no native overlay scrollbars on Windows. |
| D65 | Hero colour is painted by the **scroll container** (`background-attachment: local`), not by each page | Crossfades between pages because the container persists; one implementation for every header. |
| D66 | Icon/transport buttons **don't take focus on mouse click** (`mousedown` default prevented); still reachable with Tab | Otherwise clicking Next and then pressing Space would trigger Next again instead of pausing. |
| D67 | Directory walk reads **16 directories concurrently** with one `readdir` each | 10× faster than a sequential `opendir` walk on Windows (3 000 files: 750 ms → 70 ms). |
| D68 | Move-detection index is **partial** (`WHERE missing = 1`) and the scanner runs `PRAGMA optimize` after each scan | A full `(missing, size)` index tricked the planner into scanning every track per album on a fresh DB (20 000-track first scan: 24 s → 3 s). |
| D69 | Window caption buttons, window background and `nativeTheme` follow the app theme | Caption buttons stay visible in light mode. |
| D70 | Test hooks: `RESONANCE_USER_DATA` (isolated profile), `RESONANCE_TEST_FOLDERS` (pre-seeded folders, skips onboarding), `RESONANCE_TEST_INACTIVE` (shows the window without stealing focus) | Lets `npm run smoke` and `scripts/scale.mjs` drive the real app without touching the user's profile or keyboard focus. |
| D71 | Renderer bundle is **minified** (electron-vite leaves it unminified by default) | 1.55 MB → 0.61 MB; faster startup parse. |

## Playlist import (added 2026-12-08, scope addition approved by the user; built in M7)
| # | Decision | Why |
|---|---|---|
| D72 | Import playlists from Spotify and YouTube Music as **song lists only**, matched against local files. **Resonance never downloads audio** and never integrates download tools (yt-dlp, spotDL and similar) | Downloading from these services infringes copyright and breaks their terms. The user asked for automatic downloads; this is the agreed alternative. |
| D73 | **File import is the main path** and works offline: Spotify account-data export (JSON), CSV with header detection (e.g. Exportify), M3U/M3U8, plain `Artist - Title` text | Needs no account, no API key, no network. |
| D74 | Spotify account connection is **optional**: user's own Client ID, OAuth PKCE in the system browser, loopback redirect `127.0.0.1`, read-only scopes `playlist-read-private playlist-read-collaborative`, `GET /playlists/{id}/items` | Spotify's Feb 2026 Development Mode rules: the Client ID owner needs Premium, max 5 users, only playlists you own or collaborate on are readable. Too restrictive to be the default; **re-check the API before building**. |
| D75 | YouTube Music links via **YouTube Data API v3** with the user's own API key (`playlistItems.list`, public/unlisted playlists); video titles cleaned with the filename parser, `Artist - Topic` channels give the artist | YouTube Music has no public API of its own; its playlists are YouTube playlists. |
| D76 | Matching: ISRC first, then title/artist/duration score. ≥ 0.85 auto-match, 0.60–0.85 review, below that missing. Version words (live, acoustic, remix, instrumental, demo, edit, extended) must agree | A wrong silent match is worse than a "please confirm". |
| D77 | Missing songs **stay in the playlist** as placeholders and fill in automatically when a matching file is scanned; "Find in store" opens search pages (Bandcamp, Qobuz, 7digital, Apple Music, Amazon Music) in the browser | You can buy what's missing; the playlist completes itself as files arrive. No scraping, no affiliate links. |
| D78 | Store **ISRC** from tags (M7 migration) | Exact matching when the source provides ISRCs (the Spotify API and many CSV exports do). |
| D79 | Spotify refresh token and YouTube API key stored with Electron **`safeStorage`** (DPAPI) | Credentials never sit in plain JSON in the profile. |

## Made during M2
| # | Decision | Why |
|---|---|---|
| D80 | The queue core is a **pure reducer** `(state, action, env)`; `env` supplies artist/album keys and playability from the in-memory library. The store re-arms the engine's next track (`peekNext`) after every change | Fully unit-tested (26 queue + 7 shuffle tests); the engine always knows what comes next, so gapless works with queued songs, repeat one and repeat-all wraps too. Measured at 20 000 tracks: shuffling a context 17 ms, `next` and `peekNext` well under 1 ms. |
| D81 | **Previous**: restart after 3 s; otherwise step back through what played in *this* context (queued songs included); with no such history, the previous track in context order; else restart | Starting an album at track 2 and pressing previous should play track 1, not a song from whatever played before (found by the smoke test). |
| D82 | A context's **Play** button with shuffle on starts on a **random** track; double-clicking a track plays **that track first** and shuffles the rest. Shuffle and repeat are **global** and survive restarts | Spotify's behaviour; what people expect. |
| D83 | Jumping to a queued song **skips the songs queued before it**. "Play next" / "Add to queue" with nothing playing starts the selection as its own "Queue" context. Double-clicking the playing track restarts it | Same as Spotify; the queue never silently does nothing. |
| D84 | **Two-deck engine built in M2** (planned with EQ in M7): gapless hand-over and equal-power crossfade share one path. Standby loads 20 s before the end and starts 35 ms early under a 10 ms micro-fade; if it isn't buffered in time, the track ends and the next one loads normally | The brief lists gapless under the core engine, and the queue's `peekNext` made it cheap now. Crossfade length is the existing `playback.crossfadeSec` setting (default 0, UI in M7). |
| D85 | Player state = **two `kv` rows**: the queue (written only when it changes, debounced 1 s; 221 KB for a 20 000-track shuffled context) and the position (every 5 s while playing, and on pause). On window close or quit, main asks for a **final save** and waits ≤ 800 ms. Main validates every save with zod and rejects bad payloads | Small frequent writes, a full snapshot only when needed; the smoke test checks that changes made in the last second before closing survive a restart. |
| D86 | Restore waits for the first library snapshot, then loads the saved track **paused** at the saved position; if that file is gone it moves on to the next playable track (still paused) | Never starts playing on launch; never restores to a dead entry. |
| D87 | Windows media flyout artwork: the **640 px** cover as a **data URL** (last 20 cached) | The flyout must fetch the image itself and can't use the custom protocol; ARCHITECTURE said 512 px, but the cover cache has 64/256/640 px. |
| D88 | Tray **left-click toggles** the window (hides it if it was focused, otherwise brings it forward); the tray menu shows the playing song, Play/Pause, Next, Previous, Show, Quit | Standard Windows behaviour. The tray icon is always present (D26). |
| D89 | Queue panel: shows the first **100** upcoming context tracks ("show more" adds 400); queued songs reorder by **dragging the whole row** (no grip); context tracks can be removed or jumped to but not reordered yet. Whether the right panel is open is remembered | Fast with 20 000-track contexts; a hidden grip column misaligned the rows. |
| D90 | One right-click menu per **list** (rows carry `data-track-id`) instead of one per row; album and artist cards get Play / Play next / Add to queue (/ Go to artist). A short toast confirms queue actions | Cheaper with virtualized lists; confirmation without a modal. |
| D91 | Shortcuts: **← / →** seek 5 s (Shift = 15 s, D24), **Ctrl+S** shuffle, **Ctrl+R** repeat. Keys already handled by a menu, dialog or slider are ignored | Matches Spotify; no double handling inside widgets. |
| D92 | Enum settings are validated against their allowed values (`theme`, `rightPanel` (nullable), `normalization`) | The type-equality merge silently dropped `rightPanel: 'queue'` because its default is `null` (found by the smoke test). |
| D93 | Layout breakpoints inside the main area use **container queries** (`@container` on `<main>`) | With the right panel open, viewport breakpoints squeezed the Home quick-pick tiles to one letter per title. |
| D94 | Test hooks: `RESONANCE_TEST_HOOKS` exposes the desktop integration (thumbar/tray state, pressing a thumbar button) to Playwright; `window.__resonanceDebug.store` exposes the player store | Lets the smoke test check Windows integration and set up states the UI can't reach (e.g. queueing an unplayable file). Renderer-only, no extra privileges. |
| D95 | **No multi-select** in track lists yet: menus act on one row (album/artist menus act on all their tracks) | Multi-select arrives with playlists and drag-and-drop in M7. |

## Made during M3
| # | Decision | Why |
|---|---|---|
| D96 | **Dynamic colour** comes from the *playing* album's cover palette and tints the player bar, the Now Playing backdrop and the accent (`--np-hero`, `--np-hero-2`, `--accent`, `--accent-fg`, 600 ms morph). Setting "Colours from album art", default on | Brief: colour follows what is playing; page headers keep their own album's colour so browsing still looks right. |
| D97 | Contrast rule: move a cover colour **in lightness only**, as little as needed: hero ≥ 4.5:1 and hero-2 ≥ 7:1 against the theme text, accent ≥ 4.5:1 on the page background, accent text black or white. Covers greyer than HSL saturation 0.28 keep the theme accent | WCAG AA everywhere without losing the cover's hue; grey accents look broken. |
| D98 | Page-header tints are also adjusted for the current theme's text colour | In the light theme the dark album colours sat under dark text. |
| D99 | Full-screen Now Playing is an **overlay inside the window** (F, the player-bar cover, or the ⤢ button; Esc / F / chevron close it), not OS full screen. Focus moves to the view itself, so Space keeps playing/pausing. Lyrics beside the cover arrive with M5 | Keeps the window chrome and tray behaviour; a focused close button swallowed Space (found by the smoke test). |
| D100 | Visualizer: 64 log-spaced bars (40 Hz–16 kHz), peak per band, ≤ 60 fps, accent colour, stops once the bars settle after a pause. Battery state from `navigator.getBattery()` in the renderer; the blurred-cover drift follows the same on/off rule | Subtle and cheap; on a 240 Hz display the uncapped loop drew 4× as often. |
| D101 | Search re-rank uses an **own fuzzy scorer** (prefix / substring / OSA distance) instead of uFuzzy | FTS has already narrowed the candidates to a few hundred, so a small deterministic scorer is enough; no dependency, fully unit-tested. |
| D102 | FTS candidates are taken **per kind**: title matches ranked by bm25, plus any-column matches in rowid order; trigram fallback below 10 candidates | One overall limit returned zero songs for words many albums share; ranking every match cost ~30 ms at 20k. Now ≤ 15 ms. |
| D103 | The scanner worker keeps the search index current (per chunk; one rebuild when a scan rewrites ≥ 2,000 existing tracks; FTS `optimize` after ≥ 500 row writes); a `search.version` kv row forces a rebuild when the index format changes | Never on the UI thread; chunked writes fragmented the index and made queries 3–4× slower until merged. |
| D104 | `search.query` runs synchronously in **main** | ≤ 15 ms at 20k tracks (measured), cheaper than a worker hop. Revisit if lyrics (M5) make it slower. |
| D105 | Search keeps the previous results on screen while the next answer is on its way; the skeleton and dimming appear only after 150 ms | Answers take ~1 ms on typical libraries; anything shown sooner would flicker on every keystroke. |
| D106 | New shortcuts: **F** Now Playing, **?** shortcuts sheet, **M** mute, **Ctrl+↑/↓** volume ±5 %, **Esc** closes overlays. **L** (like) waits for Liked Songs | Completes D56 except features that don't exist yet. |
| D107 | Reduced motion also forces `animation-iteration-count: 1` | With only the duration shortened, infinite animations (skeleton shimmer, cover drift) flicker through their keyframes. |
| D108 | Test hook `window.__resonanceVisualizer` (frame counter, running flag), renderer-only | Lets the smoke test check that the visualizer runs, stops on pause and stays off with reduced motion. |

## Made during M4
| # | Decision | Why |
|---|---|---|
| D109 | Plays are **classified in main**; the renderer sends raw facts (ms heard, duration, end reason, context) | One source of truth for D35; the DB never holds outcomes computed by an older renderer. |
| D110 | Plays with **< 1 s** heard are not logged; heard time is capped at the wall-clock span + 1 s | Double-clicking through a list would otherwise fill history with zero-length "skips". |
| D111 | **Stop or quit** before the count threshold is a *partial* play, not a skip | Closing the app mid-song says nothing about the song. |
| D112 | Each play stores its **UTC offset** (`tz_offset_min`, migration 3); hour, weekday and day buckets use it | Stats stay right after travel or DST changes; no time-zone guessing at query time. |
| D113 | Stats and Wrapped run in an **analytics worker** (own read connection); history logging stays synchronous in main | Overview took 106 ms at 100k events on the main thread; logging is a µs insert. The M6 recommender joins the same worker. |
| D114 | Session = plays with gaps ≤ **30 min** | Common convention (Last.fm-style); feeds co-listening in M6. |
| D115 | Artists are credited **once per track**, primary and featured alike; minutes include skipped plays | "Night Drive (feat. Lumen)" counts for Lumen too; time listened is time listened. |
| D116 | Top lists rank by counted plays, then minutes; the overview returns the top 50 per kind (UI shows 10, "Show all") | One request per range; no separate `stats.top` channel. |
| D117 | Forgotten favourites also need **≥ 3 counted plays**; hidden, missing and unplayable songs are excluded; cached per day | A song played once long ago isn't a favourite. |
| D118 | Charts are **custom SVG** (columns, heatmap) instead of Recharts (supersedes D5 for charts) | Two small chart types; full control over the dataviz rules (tooltips, keyboard, table view) without ~100 KB. |
| D119 | Heatmap and weekday order start on the **locale's first day of the week** (`Intl.Locale` week info), Monday if unknown | en-US shows Sunday first, Romanian Monday. |
| D120 | Wrapped advances every **7 s**; Space / button pauses; ←/→ or clicking the left 30 % / right of a card moves; with reduced motion there is no auto-advance and no count-up | Story pacing like the apps people know, without forcing motion on anyone. |
| D121 | Wrapped export = `capturePage` of the card's rectangle → save dialog in **Pictures**, named "Resonance Wrapped <period> - <card>" | Pixel-identical to what's on screen, no second renderer; nothing is written without the user choosing where. |
| D122 | Wrapped covers any year or month that has plays; it compares with the previous period only when that period has plays | "+40 % vs 2025" is meaningless against an empty year. |
| D123 | "Recently played" on Home shows album, artist and genre contexts as themselves, otherwise the song's album (deduped, newest first) | Matches how people think of what they played. |
| D124 | Search: songs get a popularity boost of +0.012 per doubling of counted plays, capped at +0.04 | Settles near-ties toward songs you play; can't lift a prefix match above an exact title. Costs ~0.3 ms per query. |
| D125 | Clearing history needs a confirmation dialog (red button, Cancel focused); pausing history is a private session that logs nothing | D51; clearing can't be undone. |
| D126 | Rarely-first pages (Stats, Settings, Onboarding, Now Playing, Wrapped) are lazy chunks preloaded on idle; the scroll area no longer forces a layout on mount | The "58 ms import task" from M3 was the app's **first render at launch** (first layout + first-time compile), not the import. During a 20k import there are now 0 long tasks; the remaining ~55 ms first frame happens before the window shows. A V8 code cache (custom `app://` scheme) can shave ~15 ms more; revisit with packaging in M7. |
| D127 | Test hooks: `__resonance.history`, `__resonance.testHooks.exportDir`, `__resonance.db` (main) and `__resonanceDebug.tracker()` (renderer) | Lets the smoke test drive real plays, seed history and check exports without dialogs. |

## Made during M5
| # | Decision | Why |
|---|---|---|
| D128 | Lyrics are looked up **only while a lyrics view is on screen** (right panel or Now Playing), plus the next song's on idle while one is shown | No network traffic for songs whose lyrics nobody opens; the next song's lyrics are ready when it starts. |
| D129 | The **scanner stores local lyrics** (sidecar `.lrc`, embedded tags) while it reads each file's tags anyway; it opens a `.lrc` only when the folder listing has one. Plain local lyrics get `retry_after = 0`, so the lyrics view still tries LRCLIB for synced ones. The user's offset is kept | Lyrics search covers local lyrics without opening every song. Only files the scanner reads are covered: a `.lrc` added next to an unchanged song is picked up by **Full rescan**, or as soon as its lyrics are shown (the view re-reads sidecars every time). |
| D130 | Lyrics search uses its **own FTS5 table `lyrics_fts`** (rowid = track id), queries of ≥ 3 characters: phrase first (last word as a prefix if ≥ 2 letters), then all words; up to 10 songs in a separate "From lyrics" section with the matching line; never the top result | With lyrics in the shared `search_fts`, title queries got 2–10× slower (FTS5 keeps one list per word across all columns). Separate results stop a word in a chorus from burying the song titled with it. |
| D131 | Embedded lyrics come from music-metadata's **native tags** (USLT, SYLT, LYRICS, UNSYNCEDLYRICS, ©lyr…), not `common.lyrics`. Order: LRC text in a tag > SYLT (ms) > plain text | `common.lyrics` rewrites LRC text into its own form and drops `[offset]`. |
| D132 | Lyrics retries: LRCLIB miss → 7 days (D47); network error → 10 min (or Retry-After); plain-only LRCLIB result → asked again after 30 days; online off → asked again as soon as it is on. A cached row is valid while it is newer than the file's tags | Misses and errors heal by themselves without hammering LRCLIB; re-tagged files are re-read. |
| D133 | Sync offset uses the **LRC sign** (+ = lyrics sooner), per track, ±60 s in 0.1 s steps, saved 400 ms after the last click, kept by "Search again"; clicking the value resets it | Same meaning as `[offset:]` in files, so the two simply add up. |
| D134 | "Save found lyrics next to songs" (default **off**, D49) writes only LRCLIB synced lyrics, as `<song>.lrc`, with the `wx` flag so an existing file is never overwritten | Opt-in only, and never touches audio files or the user's own `.lrc` files. |
| D135 | Lyrics shortcut **Ctrl+L** (plain L is "like" in the brief). Inside Now Playing it shows/hides the lyrics layout (auto = shown when the song has lyrics); elsewhere it toggles the right panel's Lyrics tab | Keeps L free for likes (M6); same Ctrl+letter pattern as shuffle and repeat (D91). |
| D136 | One live lyrics view at a time: the right panel's view unmounts while Now Playing covers it | No duplicate animation loops or lookups. |
| D137 | Settings → **Online features**: master switch, "Find lyrics online" (greyed while the master is off), "Save found lyrics next to songs" (needs both). Flipping online lyrics reloads lyrics views that were waiting for it | Brief: lyrics sources and an online master switch; OFF = fully offline. |
| D138 | Tests never reach lrclib.net: `RESONANCE_LRCLIB_URL` is honoured only with `RESONANCE_TEST_HOOKS`; the smoke test serves a mock LRCLIB on localhost; the scale test points at a closed local port | Deterministic tests, no load on a free community service. |
| D139 | Search stays **synchronous in main** with lyrics (D104 holds): at 20k tracks the server P95 is 17 ms (P50 8 ms) on a busy test machine, and a lyrics query with all 20k songs having lyrics takes 2–5 ms | Within the 30 ms target; a worker hop would cost more than it saves. |

## Packaging and distribution (added 2026-12-10, at the user's request: a GitHub repo and a download)
| # | Decision | Why |
|---|---|---|
| D140 | NSIS installer, **per user** (no admin), folder can be changed, desktop + Start-menu shortcuts; app data kept on uninstall; **unsigned** | Brief: an NSIS installer with an app icon. No code-signing certificate exists, so SmartScreen warns once; the README says how to get past it. |
| D141 | No native rebuild when packaging; ship only Windows x64 binaries; Chromium locales en-US + ro | better-sqlite3 13 and sharp use N-API prebuilds that load in Node and Electron, so tests and the app share one install and packaging needs no compiler. Electron's own exe is ~250 MB of the ~340 MB installed size; the installer is ~120 MB. |
| D142 | Release installers are built in a **clean clone at a short path** and published as **GitHub Releases**; versions follow milestones (0.5.0 = M5 … 1.0.0 = M7) | NSIS can't open paths over 260 characters; a clean clone also guarantees the installer matches a commit. |
| D143 | The GitHub repository is **private**; the owner can make it public in Settings → General → Danger Zone | Publishing code or an installer to the world is the owner's call; a private repo already gives them the download (Releases) and a backup. |

## Made during M6
| # | Decision | Why |
|---|---|---|
| D144 | **Likes** live in `track_feedback.liked_at`. A like adds +3 to the song's affinity (ARCHITECTURE §5.7). **Liked Songs** is a sidebar playlist, newest like first; its date column shows when each song was liked. Plain **L** likes the playing song (D135) | Brief §E. A heart is the strongest positive signal one user gives. |
| D145 | **Hide from recommendations** is per song (`hidden_at`): the song never appears in mixes, radio, autoplay or Smart Shuffle, but still plays when picked by hand. The same menu item reads "Show in recommendations" to undo it | Negative feedback must never feel like it deleted music. |
| D146 | **Don't recommend this artist** works on the song's main artist (`artist_feedback.not_interested_at`). It removes every song credited to them from recommendations, never from the library. Undone from the same menu | Same rule as D145, one level up. |
| D147 | **Own audio feature extractor** in pure TypeScript (`shared/core/audioFeatures.ts`), **superseding D43** (essentia.js / Meyda). It analyses the middle 90 s, mono at 22,050 Hz, with 2048-point frames and a hop of 512. Features: tempo (onset-flux autocorrelation, log-normal prior around 120 BPM, true peaks only, 50–200 BPM), key (Krumhansl profiles), loudness, energy, danceability, dynamic complexity, spectral centroid and flatness, 13 MFCC, 12 chroma. `FEATURE_VERSION` re-analyses everything when the extractor changes | The user asked for a downloadable installer: shipping AGPL code in it would put the whole app under AGPL. Similarity needs coarse features, not studio-grade BPM. No WASM and a 6 KB bundle. Tested on synthetic clicks, tones and chords. |
| D148 | Analysis runs in a **hidden, sandboxed, muted window** whose preload exposes only `analysis.next/done`. It is marked internal, so it gets no app IPC and no broadcasts. Main hands out batches of 200 songs (most played first, then newest, ≤ 20 min long) and pauses **on battery, during scans and when the setting is off**. Between songs it waits at least 120 ms, or half the last song's analysis time (≤ 2 s). Other limits: 90 s per song, window closed after 4 s idle. A failure is stored with its error and not retried until the file changes (migration 5 drops a song's analysis when its size or modification time changes) | decodeAudioData needs a renderer. Separate process = playback and UI never stutter. Brief: "never compete with playback". |
| D149 | The audio part of similarity uses a **22-number vector**: log₂ folded tempo (left out below 0.1 confidence), key on the circle of fifths (cos/sin × strength, minor → relative major), mode, loudness, energy, danceability, dynamics, log₂ centroid, flatness, MFCC 1–12. The vector is z-scored over the library and weighted per dimension. Audio counts only when both songs are analysed (D39 renormalises) | Octave errors and relative keys stop looking like opposites; unanalysed songs are not penalised. |
| D150 | The recommender runs in the **analytics worker** (beside stats). It keeps mixes in `mixes` / `mix_tracks` until local midnight. It rebuilds them early only when the library changes (counts, newest add/update, analysed songs in steps of 50 above 200) or the cold-start state flips, never on each play. Neighbour lists are computed in memory (80 per seed) instead of `track_neighbors` | D42: mixes stay stable through the day. Measured at 20k songs: first build 256 ms, cached 34 ms, song radio 64–97 ms, Smart Shuffle 94 ms; 0 long tasks on the UI thread. |
| D151 | **Mixes**: Daily Mix 1–6 (k-means, k ∈ [2, 6] by silhouette, over genres, main artist, sound and decade; 50 songs = 60% favourites + neighbours with ≤ 2 plays, 15% new; the first 3 are favourites). Also On Repeat (≥ 2 counted plays in 30 days, top 30), Repeat Rewind (≥ 3 plays, none in 60 days) and Discover in your library (MMR λ 0.7 over 150 candidates, 30 songs). Then Time Capsule (a decade with ≥ 8 songs, rotating daily, 40 songs) and Fresh in your library (added ≤ 60 days ago, newest first, 50). A mix with < 5 songs is not shown. **Cold start** (< 20 counted plays, D41): mixes come from likes + the library, say "Made from your library", and the page explains it | The brief's mix set, sized for libraries from 25 to 20,000 songs. |
| D152 | Mix artwork is **generated**: a collage of up to 4 album covers under a colour wash, with the mix's name. Colours are fixed per mix (Daily Mix 1 is always violet) | No network images; a mix is recognisable at a glance and keeps its look from day to day. |
| D153 | **Radio is anchored to its seeds**. Score = 0.4 × similarity to the recent songs + 0.6 × similarity to the seed(s). Only candidates ≥ 0.5 × the best score are drawn, weighted by score² × freshness (0.25 if played recently) × artist cooldown (0.15 if among the last 3) × taste, with ε = 0.15. Song radio starts with the song. Artist and album radio use their top 3 songs by affinity as seeds and start with the first. A station plays **in order** (shuffle and Smart Shuffle off) and refills itself as it nears its end | Without the anchor a station drifted genre by genre ("stays close to the seed" test: 0.4 → passes). |
| D154 | **Autoplay** (Settings, default on): when ≤ 1 song of the context is left, nothing is queued by hand and repeat is off, up to 10 similar songs are added in the queue's autoplay layer. They are seeded by the last 3 songs played and refilled while they play. They never repeat the context or the last 300 songs. If the worker fails or finds nothing, the queue simply ends | The brief's "keep playing similar songs"; stopping in silence is the worse failure. |
| D155 | **Smart Shuffle** is the shuffle button's third state (off → shuffle → Smart Shuffle ✨ → off; also Ctrl+S), offered by default (Settings → "Offer Smart Shuffle"). It adds songs similar to the context as a whole but not in it, one after every 3–4 context songs, 6 at a time, keeping ≥ 3 ahead. Picks show a ✨ in the queue and the player bar, can be removed, are logged as `smart_shuffle`, and are dropped when shuffle goes off or a station starts. It is not offered on a station | Spotify-like, but the picks stay visible and removable, and the context still plays in full. |
| D156 | Smoke test: autoplay is off until the M6 section, so earlier checks keep a queue that ends where it ends. In the 20k scale run, search P95 was 29–45 ms with or without the background analysis; the isolated 20k benchmark gives 11.6 ms. This is machine load, not M6 code | Recorded so a later run can compare like with like. |

## Made during M7
| # | Decision | Why |
|---|---|---|
| D157 | **10-band equalizer**: octave bands 31 Hz–16 kHz (low and high shelves at the ends, peaking bands with Q 1.41 between), ±12 dB in 0.5 dB steps, 13 presets plus Custom, and a pre-amp. The pre-amp is **automatically lowered by the largest boost**, so boosting a band never clips a full-scale song. EQ off = unity gain | Brief: EQ in playback settings. Automatic headroom is what makes "Bass boost" safe on loud masters. |
| D158 | **Volume normalisation**: Off / Automatic (default) / Song / Album. ReplayGain 2 tags win, lifted 4 dB (≈ −14 LUFS, the level streaming services use); a boost never lifts the tagged peak past full scale. Automatic uses the album gain when an album plays in order and the song gain otherwise. Songs without tags are only **turned down**, from the loudness the background analysis measured (target −13 dBFS RMS, at most −15 dB) | Albums keep their quiet and loud songs; an untagged song never gets a guessed boost that could clip. |
| D159 | **Manual playlists** keep ordered entries that remember each song (title, artist, album, length, ISRC, path), not only a track id, up to 10,000 entries. Songs are added with "Add to playlist" in song menus and in the menus of albums, artists, playlists and mixes (all their songs), or by dragging a song onto a playlist in the sidebar. A song already in the playlist is skipped with a note. Reorder by dragging or with Alt+↑/↓. A playlist can have a name, description and custom cover; without a cover it shows a 2×2 collage | Brief §G. A playlist survives files moving or disappearing (D17), and imported songs you don't have keep their place. |
| D160 | **Smart playlists** are rules over title, artist, album, genre, year, plays, skips, length, BPM, date added, last played and liked (all or any; ≤ 20 rules), plus an optional limit (≤ 10,000) and an order. They compile to one parameterised SQL query, run when the playlist is opened (cached 60 s for sidebar counts). Text rules compare normalised text; a song with several artists or genres matches when any of them does; "not played in N days" includes songs never played; "Random" order is seeded by the day | Always current with no bookkeeping; values only ever reach SQL as parameters. |
| D161 | **Import is file-based in 1.0** (D73): Spotify account-data JSON, CSV with header detection (Exportify and similar), M3U/M3U8 and `Artist - Title` text; several files at once, reviewed before anything is created. The **Spotify account connection (D74) and the YouTube Data API link (D75) are postponed**: both need the user's own developer credentials, and Spotify's 2026 Development Mode rules make it a poor default. YouTube Music playlists can come in as a CSV or text list of titles | Files cover every source with no account, key or network; the API paths can be added later without changing the playlist model. |
| D162 | Matching (D76) runs in the analytics worker, off the UI thread. Added: a candidate whose title similarity is below 0.7 is capped at 0.55, so another song by the same artist is never offered as "please confirm"; M3U entries match by file path first | Found by the smoke test: an imported "Night Bus" by Lumen was offered as a different Lumen song. |
| D163 | **Placeholders** (D77) show "Not in your library", are skipped by playback, and fill in by themselves when a scan brings a file that matches (ISRC, path, or a score ≥ 0.85). **Find in store** opens a fixed search page (Bandcamp, Qobuz, 7digital, Apple Music, Amazon Music) for artist + title, only on a click. **Export** writes an extended M3U8 (UTF-8, absolute paths); placeholders are left out and counted | D77 as planned; M3U8 is what other players open. |
| D164 | **Crossfade** 0–12 s in 1 s steps (default off); songs of one album played in order are never crossfaded, they stay gapless. Gapless can be switched off | A crossfade between tracks of a live or concept album cuts into music made to flow. |
| D165 | **ISRCs** are read from tags at scan time (D78). Songs scanned before 1.0 get theirs when their file changes or with **Settings → Music folders → Full rescan**; the upgrade doesn't force a re-read | Re-reading every file of a 20,000-song library takes minutes; title, artist and length matching works without ISRCs. |
| D166 | **Settings**, complete: Music folders, Appearance, Playback (crossfade, gapless, normalisation, EQ), Recommendations, Online features (master switch, lyrics, covers, Last.fm key, contact), Desktop (close to tray, global media keys, mini player), History, Storage (sizes and Clear cache), About | Every item on the brief's settings list. |
| D167 | **Mini player** = the main window in a compact mode, not a second window: 320×320 by default (240×220 to 640×640), always on top, with the cover, title, like, seek bar and controls. Ctrl+Shift+M or the player-bar button opens it; its back button or its close button returns to the full window; its place and size are remembered and checked against the screens | One renderer = one audio engine: no hand-over glitch and no second process. |
| D168 | **Last.fm** (the user's own API key, checked to be 32 hex characters before any request): only **artist.getSimilar** and **artist.getTopTags**, for the library's artists, most played first, one request every 0.5 s. Similar artists outside the library are dropped; tags need a count ≥ 10, skip non-musical ones ("seen live", "favorites"…) and stop at 8 per artist. Results are kept 30 days. A key Last.fm rejects stops the job and Settings says so. **track.getSimilar is not used** | One call per song would be 20,000 requests for a large library; artist-level data gives most of the lift. The recommender's online part (D39) uses artist similarity and shared tags (× 0.6). |
| D169 | **Missing album covers** come from MusicBrainz + the Cover Art Archive: a release-group search by album and album artist ("Various Artists" for compilations), one request a second. A result is taken only with MusicBrainz score ≥ 90, the **same title** once editions in brackets are set aside (case, accents, punctuation, "the" and "and" ignored), the same kind of record (a live, remix or demo record is another one) and artist similarity ≥ 0.8. The 500 px front image is stored as a cover (`source = 'caa'`) that rescans keep unless the files bring their own, and it becomes the album artist's picture when they have none. Each album is looked up once per 30 days (7 after an error) | A wrong cover is worse than none: the smoke test checks that "Quiet Room" doesn't get "Quiet Rooms (Live at the Barbican)". |
| D170 | **Clear cache** removes online data only: cached responses, lyrics found online, Last.fm data, the memory of past lookups, and cover images nothing uses. Covers in use (including ones found online), lyrics from files, the library, history, likes and playlists stay. It is disabled while a scan runs; the online jobs start again afterwards | "Cache" must never mean losing something the user made or chose. |
| D171 | Online jobs start 20 s after launch, after each scan and when the online settings change. They pause while scanning or offline, and a 429/503 with Retry-After pauses them (≤ 10 min). The network client queues **per host and port**, so each service keeps its own pace. An optional contact (email or web address, Settings → Online) is added to the User-Agent `Resonance/<version> (personal desktop music player; <contact>)` | MusicBrainz and LRCLIB ask apps for a way to reach whoever runs them; nothing is sent unless the user typed it. |
| D172 | Tests never reach MusicBrainz, the Cover Art Archive or Last.fm: `RESONANCE_MB_URL`, `RESONANCE_CAA_URL` and `RESONANCE_LASTFM_URL` are honoured only with `RESONANCE_TEST_HOOKS` (D138), and in test mode a service without one is off. The smoke test serves all three as mocks on localhost | Same reason as D138. |
| D173 | Still **no multi-select** in song lists (D95): one song is added by menu or drag; albums, artists, playlists and mixes add all their songs from their own menus | Kept the M7 scope; drag-and-drop and whole-album adds cover the common cases. |
| D174 | Measured at 20,000 songs (`scripts/scale.mjs`, M7): a 5,000-song playlist is filled in 128 ms, opened in 12 ms, reordered in 15 ms and exported in 18 ms; a smart playlist matching all 20,000 songs is counted in 33 ms and opened in 99 ms; the playlist list takes 12 ms; a 2,000-song CSV import (1,800 in the library, 200 not) is matched in 1.5 s with all 1,800 found and the 200 missing. **0 long tasks** on the UI thread throughout, also while scrolling the 5,000-song playlist | Smart playlists can stay evaluated on open (D160); matching in the worker keeps large imports off the UI thread (D162). |
