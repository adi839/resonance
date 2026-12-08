You are building "Resonance" — a beautiful desktop music player for Windows that plays the user's
locally downloaded music. Think Spotify / YouTube Music, but for local files: it watches music folders,
builds a library, and gets smarter the more I listen.

TECH STACK (fixed)
- Electron + React + TypeScript, bundled with electron-vite (Vite).
- Styling: Tailwind CSS + Framer Motion for animation. State: Zustand.
- Database: better-sqlite3 (in the main process), with FTS5 for search.
- Metadata: music-metadata. Folder watching: chokidar.
- Virtualized lists (TanStack Virtual or react-virtuoso) so libraries with 20k+ tracks stay smooth.
- Strict process separation: contextIsolation on, nodeIntegration off, a typed preload IPC bridge.

=====================================================================
PHASE 0 — RESEARCH FIRST (mandatory, before writing any app code)
=====================================================================
Before you write code, research how each system below really works, and write what you find to
docs/RESEARCH.md (short notes, the decisions you made, and source links). Use web search if you have it.
At minimum, cover:
1. How Spotify's shuffle works. Spotify's 2014 engineering post explains that pure random felt
   "not random" to users, so they spread songs by the same artist evenly across the playlist
   (an approach inspired by dithering). Also: how "Smart Shuffle" mixes in recommended tracks.
2. How Spotify / YT Music recommendations work at a high level: collaborative filtering,
   content-based filtering on audio features, co-occurrence / session embeddings (e.g. word2vec-style
   "tracks that appear together"), the explore vs. exploit balance, Daily Mix clustering, and how
   that can be scaled down to ONE user's local library plus optional internet data.
3. What counts as a "play" vs. a "skip" (Spotify counts a stream after ~30 s) and how listening
   history feeds stats such as Wrapped and Top Tracks over 4 weeks / 6 months / all time.
4. Synced lyrics: the LRC format ([mm:ss.xx] timestamps, the enhanced word-level variant, the
   [offset:] tag), sidecar .lrc files, embedded ID3 USLT/SYLT tags, and the free LRCLIB API
   (https://lrclib.net — /api/get and /api/search; no key needed; send a User-Agent naming the app).
5. Audio in Electron: streaming local files through a custom protocol (protocol.handle) WITH HTTP
   Range support so seeking works; the Web Audio API graph (AnalyserNode, BiquadFilter EQ, GainNode);
   gapless playback and crossfade with two alternating audio elements; ReplayGain / loudness normalization.
6. Optional online enrichment: Last.fm API (track.getSimilar, artist.getSimilar, top tags; the user
   supplies an API key), MusicBrainz + Cover Art Archive for missing cover art (respect the
   1 request/second rate limit and send a proper User-Agent).
7. Local audio feature extraction in JS (essentia.js or Meyda): BPM, energy, loudness, spectral
   centroid, key. Check how fast it is, and run it in a worker so the UI never blocks.
Then write docs/ARCHITECTURE.md (processes, DB schema, IPC API, module layout), show it to me,
and only then start building.

=====================================================================
FEATURES
=====================================================================
A. LIBRARY & FOLDER WATCHING
- First-run onboarding: choose one or more music folders. These can be changed later in Settings.
- Formats: mp3, flac, m4a/aac, ogg/opus, wav.
- Scan in a worker thread: read tags (title, artist, album artist, album, track/disc no., year,
  genre, duration, bitrate, embedded cover, ReplayGain). Fall back to parsing "Artist - Title"
  from the filename when tags are missing.
- Incremental rescans (compare path + size + mtime). chokidar watches live for added, removed,
  or renamed files. Show a progress indicator while scanning.
- Extract cover art once into a thumbnail cache (several sizes). Compute each album's dominant
  colors (node-vibrant or similar) and store them for theming.
- Group by Artists / Albums / Genres / Folders. Handle "feat." artists and compilations
  (album artist).

B. PLAYBACK ENGINE
- Play/pause, seek, next/prev ("prev" restarts the track if you are past 3 s), volume plus mute.
- Gapless playback, optional crossfade (0–12 s), ReplayGain/normalization toggle, 10-band EQ with presets.
- Remember the queue, the current track and the position between app restarts.
- Windows integration: media keys and the navigator.mediaSession metadata/artwork (the Windows
  media flyout), taskbar thumbnail buttons (prev/play/next), tray icon, single-instance lock.

C. QUEUE, SHUFFLE, REPEAT (these must feel right)
- A play "context": album, playlist, artist, search results, a mix.
- The queue has two layers, like Spotify: "Play next" / "Add to queue" items (priority queue),
  then the rest of the context.
- Shuffle:
  * Turning shuffle ON keeps the current track playing and shuffles the rest. Turning it OFF goes
    back to the original order from the current track. Keep both orders in memory.
  * No track repeats until the whole context has played.
  * Use an artist-spreading algorithm (Spotify-style, see the research): group tracks by artist,
    shuffle inside each group, spread each group evenly across the list with a random start
    offset and small random jitter, then merge. Back-to-back tracks by the same artist should
    be rare.
  * "Smart Shuffle" option: insert a recommended track from the library about every 3–4 songs,
    and mark it with a sparkle icon.
- Repeat: off / all / one.
- Queue panel: drag-to-reorder, remove, "clear queue", and the history of what played before.
- Autoplay: when the queue ends, keep playing similar tracks (see the radio below). There is a
  toggle in Settings.
- Unit-test the shuffle (no repeats, artist spacing measured over many runs, the on/off
  round-trip) and the queue logic.

D. LISTENING HISTORY & STATS
- Log every play event: track, start time, ms listened, % listened, source/context, and
  completed / skipped. A skip is < 30 s or < 50% for short tracks. A play counts after 30 s.
- Group events into sessions (a gap of more than 30 min starts a new session). The recommender uses these.
- Stats page with beautiful charts (Recharts or visx):
  top tracks / artists / albums / genres for 4 weeks · 6 months · all time; total listening time;
  listening heatmap by hour × weekday; streaks; most skipped; "forgotten favorites".
- A "Wrapped"-style animated story recap for any year or month (full-screen cards with big
  numbers and cover-art collages), exportable as an image.
- Recently played on Home. A "Clear history" option and a "Pause history" (private session) toggle.

E. RECOMMENDATIONS (local-first, internet makes it better)
Build a recommender module that is easy to test, in layers:
1. Affinity score per track/artist/genre: sum of plays with exponential time decay
   (half-life ≈ 21 days), + a bonus for liked tracks, − a penalty for skips (stronger for early
   skips), + a completion-rate factor.
2. Track similarity, built from:
   - metadata: same artist / album artist, shared genre/tags, year proximity;
   - co-listening: tracks played in the same sessions or right after one another
     (item-item co-occurrence with PMI normalization, or small word2vec-style embeddings
     trained on my sessions);
   - audio features (from essentia.js/Meyda, computed in the background, cached in the DB):
     a normalized vector → cosine similarity;
   - optional online: Last.fm similar tracks/artists and tags, matched against the local library.
   Combine them with weights and cache the top-N neighbours per track.
3. Surfaces on Home (each with a "Because you listened to X" explanation):
   - "Daily Mixes" 1–6: cluster my top tracks (k-means over the feature + genre vectors). Each
     mix is about 60% familiar favorites and 40% similar tracks I rarely play. They refresh daily.
   - "On Repeat" (most played in the last 30 days), "Repeat Rewind" (once loved, not played
     for more than 60 days), "Discover in your library" (never or rarely played but similar to
     my favorites), "Time capsule" (by year), "Recently added".
   - Track / artist / album "Radio": start from a seed and keep picking similar tracks.
   - Exploration vs. exploitation: about 15% of picks are novel. Never repeat a track inside a mix.
4. Cold start (no history yet): build mixes from metadata and audio features only, and say so in the UI.
- Likes: a heart on every track, a "Liked Songs" playlist. Also "Hide this song" / "Not interested" (a negative signal).

F. SYNCED LYRICS
- Sources in priority order: a .lrc file next to the audio file → embedded SYLT/USLT tags →
  LRCLIB online (match by artist, title, album and duration ±2 s), cached in the DB → plain
  unsynced lyrics as a fallback.
- An LRC parser with unit tests (multiple timestamps per line, offset tag, enhanced word timing).
- The Now Playing lyrics view: the active line is big and bright, past/future lines are dimmed
  and blurred, smooth auto-scroll (pauses while the user scrolls, comes back after 3 s), click a
  line to seek there, word-by-word highlight when word timings exist, a per-track sync offset adjuster.
- Optional: save downloaded lyrics as .lrc next to the file.

G. PLAYLISTS & SEARCH
- Create/rename/delete playlists, add via drag-and-drop or the context menu, custom cover
  (a 2×2 collage by default), import/export M3U.
- Smart playlists defined by rules (genre is X, plays > N, added in the last 30 days, not played in 6 months…).
- Instant global search (Ctrl+K) across tracks, artists, albums, playlists and lyrics, using
  SQLite FTS5 plus fuzzy matching. It forgives typos and diacritics.

=====================================================================
DESIGN — it must look premium
=====================================================================
- Layout like Spotify/YT Music: a collapsible left sidebar (Home, Search, Library, Stats,
  playlists), the main content area, a persistent bottom player bar, a right panel that can be
  toggled (Queue / Lyrics / Now Playing info).
- Dark theme first (with a light theme too). Use album-art-driven dynamic color: the page header
  gradient and the Now Playing background come from the current cover's dominant colors, and
  transitions between them are smooth.
- Full-screen "Now Playing" view: a large cover, a blurred animated cover background, lyrics
  beside it, and an optional audio visualizer (AnalyserNode, bars or a waveform) that is subtle
  and turns off in battery-saver mode.
- Micro-interactions: hover play buttons on cards, skeleton loaders, spring animations, an
  equalizer-bars "now playing" indicator on the active row, smooth page transitions.
- Typography: Inter or Geist. A consistent spacing scale, rounded cards, glassmorphism on
  overlays. Do not use cheap-looking defaults.
- A mini-player mode (a small always-on-top window).
- Keyboard shortcuts (Space, ←/→ seek, Ctrl+←/→ prev/next, L like, Ctrl+K search) and a shortcut help sheet.
- Accessible: visible focus states, ARIA labels, sufficient contrast.
- The UI language is English, with all strings in one i18n file so I can add Romanian later.

=====================================================================
SETTINGS
=====================================================================
Music folders (add/remove/rescan), playback (crossfade, gapless, normalization, EQ), autoplay,
smart shuffle, lyrics sources, online features master toggle (OFF = fully offline), Last.fm API
key, cover-art fetching, history pause/clear, theme, cache size and a cache-clear button.

=====================================================================
ENGINEERING RULES
=====================================================================
- Never block the UI thread: scanning, feature extraction and recommendation building run in
  worker threads or utility processes.
- Every network call is optional, has a timeout, is cached, and is rate-limited. The app must work
  100% offline.
- Never modify my audio files unless I explicitly use an "edit tags" feature that asks for confirmation.
- Use Vitest unit tests for: shuffle, queue, play/skip classification, affinity scoring,
  similarity, the LRC parser, and the filename fallback parser.
- Package with electron-builder into a Windows installer (NSIS) with an app icon.
- Write a README with setup, a feature list and screenshots.

=====================================================================
MILESTONES (build in this order; at the end of each one, run the app, check it works, then summarize)
=====================================================================
M0 Research + architecture docs (wait for my OK)
M1 Project skeleton, DB, folder scan + watcher, library views, basic playback
M2 Player bar, queue, shuffle/repeat (with tests), media keys, state persistence
M3 Design polish: dynamic colors, Now Playing view, animations, search
M4 History logging + Stats page + Wrapped
M5 Synced lyrics (local + LRCLIB)
M6 Audio features + recommender + Home mixes + radio/autoplay + smart shuffle
M7 Playlists/smart playlists, settings, EQ/crossfade, mini-player, packaging

Ask me questions only when a decision really needs me. For everything else, pick sensible
defaults and write them down in docs/DECISIONS.md.
