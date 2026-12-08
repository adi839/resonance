# Resonance — Phase 0 Research

Short notes on how each system works, what I decided for Resonance, and where the information came
from. Researched 2026-12-08. Where a primary source could not be read, that is said explicitly.

---

## 1. Shuffle

### Findings
- **Pure random feels wrong.** Spotify's original shuffle was a plain Fisher–Yates permutation. Users
  complained it "wasn't random" because it sometimes played the same artist two or three times in a row.
  That is the clustering illusion: true randomness produces clusters, and people read them as a pattern.
- **Spotify's 2014 fix (inspired by image dithering).** Instead of random noise, spread each artist's
  songs out evenly across the list:
  1. Group the tracks by artist.
  2. Shuffle each artist's group internally.
  3. For an artist with *n* tracks, place them at roughly equal intervals of `1/n` of the playlist length.
     Start at a **random offset** inside the first interval, so not every artist starts at the top.
  4. Let each gap vary randomly (the post's example: an artist with 4 songs lands about every 25%,
     but each gap varies between about 20% and 30%), so the result does not look mechanical.
  5. Merge all artists by sorting on these positions.
  6. The same idea can be nested (spread albums within an artist) to keep songs from one album apart too.
- **Spotify 2025: "Fewer Repeats".** The randomness itself is unchanged. Spotify generates several random
  orderings and keeps the "freshest" one: an ordering is penalised when recently played tracks appear
  early, more so the earlier they are and the more recently they were played. No numbers were published.
- **Smart Shuffle (2023).** Reshuffles a playlist and adds recommendations that "fit its vibe". Inserted
  tracks have a **sparkle icon**, and the Now Playing bar can explain why a song was suggested. The saved
  playlist is never changed; inserts exist only in the listening session. Community reports say about
  **one recommendation for every three tracks** on playlists longer than 15 songs (not officially confirmed).
  A "minus" button removes a suggestion and stops it being suggested again.

### Decisions for Resonance
- Artist-spread shuffle exactly as above, with **album spreading nested inside each artist group**,
  gap jitter of ±20% of the ideal spacing, and a final **repair pass** that swaps away any remaining
  back-to-back same-artist pairs when a swap partner exists.
- Add a **freshness tie-break** borrowed from 2025: generate 4 spread orderings and keep the one that
  puts the fewest recently played tracks (last 24 h) in its first 10 slots. Cheap, and it matches the
  "fewer repeats" feeling.
- Smart Shuffle: insert one recommendation after every **3 or 4** context tracks (randomised so it
  does not feel metronomic), sparkle icon, a "Why this?" tooltip, and a "Not for this mix" action
  that records a negative signal.

### Sources
- Spotify Engineering, "How to shuffle songs?" (Feb 2014): https://engineering.atspotify.com/2014/02/how-to-shuffle-songs —
  **currently returns 404** (also the old https://labs.spotify.com/2014/02/28/how-to-shuffle-songs/ redirect);
  the algorithm above comes from the search-index summary of the post and secondary write-ups.
- Matt Montag, "Shuffle Algorithms for Music" (commentary; "an even distribution with separation of
  similar tracks"): https://mattmontag.com/?p=1308
- Spotify Engineering, "Shuffle: Making Random Feel More Human" (Nov 2025):
  https://engineering.atspotify.com/2025/11/shuffle-making-random-feel-more-human
- Spotify Newsroom, Smart Shuffle (Mar 2023): https://newsroom.spotify.com/2023-03-08/smart-shuffle-new-life-spotify-playlists/
- Community thread on the insert rate: https://community.spotify.com/t5/Your-Library/How-does-Smart-Shuffle-actually-work/m-p/6161414

---

## 2. Recommendations

### Findings
- **Collaborative filtering (CF).** "People who play A also play B." At Spotify scale this is matrix
  factorisation over the user×track play matrix. With **one user** there is no "other people", so classic
  CF does not apply directly. What *does* transfer is **item-item co-occurrence inside my own sessions**.
- **Sequence / co-occurrence embeddings.** Research on Spotify playlist data trains word2vec (CBOW or
  skip-gram, negative sampling) by treating each playlist as a "sentence" and each track as a "word";
  tracks that appear together end up close in the vector space (cosine similarity). For a single user
  with a few thousand play events, a count-based equivalent is more stable:
  **PPMI / NPMI over co-occurrence counts** (Levy & Goldberg showed skip-gram with negative sampling is
  implicitly factorising a shifted PMI matrix).
- **Content-based filtering.** Uses audio features (tempo, energy, timbre, key) and metadata (artist,
  genre, tags). This is the only signal available on day one, so it carries cold start.
- **Explore vs. exploit.** Greedy recommenders (always the highest-scoring track) stop learning and never
  surface new things. Academic work frames music recommendation as a multi-armed bandit. A small,
  fixed exploration rate (ε-greedy) captures most of the benefit for one user.
- **Daily Mix.** Spotify's newsroom: up to **six** mixes, built from listening history and explicit
  feedback, each grouping the user's most-played artists into a coherent cluster, ordered by how much
  each cluster reflects the user's listening, with **less discovery than Discover Weekly**. Spotify has
  not published the clustering method. Its 2023 engineering post on clustering uses HDBSCAN, but not
  specifically for Daily Mix. Deezer's equivalent (arXiv) uses clusters plus diversity (MMR).

### How it scales down to one local library (what Resonance does)
| Spotify signal | Local equivalent |
|---|---|
| CF across users | Item-item **NPMI over my own sessions** (same session, ±3 positions apart, weighted 1/distance) |
| Audio-feature content model | essentia.js features → normalised vector → cosine |
| Tag / editorial metadata | Genre, artist, album artist, year (+ Last.fm tags if online) |
| "Fans also like" graph | Last.fm `track.getSimilar` / `artist.getSimilar`, matched to the local library |
| Bandit exploration | ε = 0.15 novel picks, sampled by similarity (softmax) from rarely played tracks |
| Daily Mix clusters | k-means++ (k = 2…6, chosen by silhouette) over feature + genre vectors of my top tracks |

Word2vec-style embeddings are kept as an **experimental layer** for later (they need far more sessions
than a new user has); NPMI ships first.

### Sources
- Word2vec on Spotify playlists (40-dim CBOW over 276.5M playlists): https://diposit.ub.edu/dspace/bitstream/2445/130481/3/memoria.pdf
- Exploration/exploitation in sequential music recommendation: https://arxiv.org/pdf/1812.03226
- Bandit-based interactive music recommendation (content + novelty): https://arxiv.org/pdf/1311.6355
- Spotify Newsroom, "understanding the app" (Daily Mix description): https://newsroom.spotify.com/tag/understanding-the-app
- InfoQ on Spotify's recursive embedding & clustering (HDBSCAN): https://www.infoq.com/news/2024/01/spotify-clustering/
- Levy & Goldberg (2014), "Neural Word Embedding as Implicit Matrix Factorization" (SGNS ≈ shifted PMI) — known reference, not re-fetched.

---

## 3. Plays, skips and stats

### Findings
- **A stream counts after ~30 s** of playback. That is the industry convention (royalty counting); I could
  not find an official Spotify page for it in this pass, but it is what the brief asks for and it is
  widely documented.
- Spotify's **Top Items** API has three windows: `short_term` ≈ last **4 weeks**, `medium_term` ≈ last
  **6 months** (default), `long_term` ≈ about **1 year** (described as "all time" in older docs).
  Spotify ranks by a calculated **affinity**, not by raw play counts, and offers no per-month history.
- Wrapped-style stats are aggregates over the play log: minutes listened, top artists/tracks/genres,
  listening "personality" by time of day, discovery counts.

### Decisions
- Play classifier (pure function, unit-tested):
  - `threshold = min(30 s, 50% of duration)`.
  - **Counted play** when the time actually heard (not the seek position) reaches the threshold.
  - **Skip** when the user moved on (next / picked another track / prev) before the threshold.
    An **early skip** is a skip under 10 s and is penalised harder by the recommender.
  - **Completed** when the track ended naturally or ≥ 90% was heard; otherwise **partial**.
- Sessions: a new session starts after **> 30 min** without playback.
- Stats windows: **4 weeks = 28 days, 6 months = 182 days, all time = everything** (we have the full log
  locally, so "all time" really is all time). Top lists rank by counted plays and break ties by ms
  listened. Because the log is local, Resonance can do what Spotify's API cannot: Wrapped for **any
  month or year**.

### Sources
- Spotify Web API, Get User's Top Items (time ranges): https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks
- Community discussion of long_term window behaviour: https://community.spotify.com/t5/Spotify-for-Developers/Get-User-s-Top-Items-time-range-long-term-data-is-wrong/m-p/5526592/highlight/true

---

## 4. Synced lyrics

### Findings
- **LRC format.** One line per lyric, prefixed by `[mm:ss.xx]` (centiseconds; `[mm:ss.xxx]` and
  `[mm:ss]` also occur). A line can carry **several timestamps** (`[00:12.00][01:30.50]Chorus`) for repeated
  lines. ID tags at the top: `[ar:]`, `[ti:]`, `[al:]`, `[by:]`, `[length:]`, and **`[offset:±ms]`**, a
  global shift in milliseconds where **`+` makes lyrics appear sooner** (time = t − offset). Players
  disagree on the sign, so the per-track offset adjuster in the UI also covers files that got it wrong.
- **Enhanced LRC (A2 extension).** Adds word-level timing inside a line with angle brackets:
  `[00:12.00]<00:12.00>Hello <00:12.50>world`. This drives karaoke-style word highlighting.
- **Sidecar files.** `Song.lrc` next to `Song.mp3` (same base name) is the de-facto convention.
- **Embedded tags.** ID3v2 **USLT** = unsynchronised (plain) lyrics; **SYLT** = synchronised lyrics, with a
  timestamp format (2 = milliseconds is the common case) and a content type (1 = lyrics). FLAC/Vorbis
  files often store LRC text inside a `LYRICS` (or `SYNCEDLYRICS`) comment, so plain lyrics are scanned for
  LRC timestamps and parsed as synced when found. music-metadata v11 exposes lyrics as `ILyricsTag`
  (with an LRC parser built in); exact SYLT mapping is to be verified with real files in M5.
- **LRCLIB** (free, no key, CORS-enabled):
  - `GET https://lrclib.net/api/get?track_name=&artist_name=&album_name=&duration=`: track and artist are
    required; album recommended; duration in seconds, and a record is only returned if it matches
    **within ±2 s**. A miss returns **404 `TrackNotFound`**.
  - `GET /api/get/{id}`: fetch by LRCLIB id.
  - `GET /api/search?q=` or `?track_name=&artist_name=&album_name=`: up to **20 results**, no paging.
  - Record fields: `id, trackName, artistName, albumName, duration, instrumental, plainLyrics,
    syncedLyrics, hasWordSync`.
  - **User-Agent**: identify the app with name, version and a homepage/contact.
  - Rate limits (approximate, not a contract): ~45 req/min per IP without an identifying UA, ~90 with
    one; over-limit → **429 with `Retry-After`**, which must be honoured. Batch work: send requests
    sequentially, 200–500 ms apart.

### Decisions
- Source order: sidecar `.lrc` → embedded SYLT → embedded LRC-in-USLT/LYRICS → LRCLIB `/api/get`
  → LRCLIB `/api/search` (best match by duration ±2 s and normalised title/artist) → plain lyrics.
- Cache everything in the `lyrics` table, including **negative results** (retry a miss after 7 days).
- UA: `Resonance/<version> (personal desktop music player)`. A contact URL can be added in Settings;
  the user's email is never sent automatically.
- Writing `.lrc` sidecars is **opt-in** (it writes into the music folder).

### Sources
- LRCLIB API docs: https://lrclib.net/docs (full text at https://lrclib.net/docs.md and https://lrclib.net/llms-full.txt)
- LRC format (Wikipedia; offset sign convention and A2 enhanced format): https://en.wikipedia.org/wiki/LRC_(file_format)
- Emby notes on LRC/offset support differences: https://emby.media/learn/articles/libraries-collections/music/lyrics/Library-LRC.html
- ID3v2.4 frames (USLT, SYLT): https://mutagen-specs.readthedocs.io/en/latest/id3/id3v2.4.0-frames.html
- SYLT timestamp-format discussion: https://support.symfonium.app/t/sylt-frame-not-detected-parsed/5658
- music-metadata LRC parser typings: https://cdn.jsdelivr.net/npm/music-metadata@11.12.3/lib/lrc/LyricsParser.d.ts

---

## 5. Audio in Electron

### Findings
- **Custom protocol.** Register the scheme as privileged **before `app.ready`**
  (`standard`, `secure`, `supportFetchAPI`, **`stream: true`**). Media elements expect buffered responses
  unless `stream` is set. Then serve it with `protocol.handle(scheme, handler)`.
- **Range support.** Seeking needs `206 Partial Content` with `Content-Range`, `Accept-Ranges: bytes`
  and `Content-Length`. Forwarding to `net.fetch('file://…')` is the shortest path, but there are
  open reports of local media playback failing that way (electron/electron#40447; PR #41052 fixed
  related forwarding bugs). The robust approach is to **parse `Range` ourselves** and return a
  `Response` wrapping `fs.createReadStream(path, { start, end })` (converted with `Readable.toWeb`).
- **Web Audio graph.** An `<audio>` element can be routed into Web Audio **once** via
  `createMediaElementSource`. After that, all its output goes through the graph:
  source → `GainNode` (fade) → `GainNode` (ReplayGain) → 10× `BiquadFilterNode` (EQ) → master `GainNode`
  → `AnalyserNode` (visualiser) → destination.
- **Gapless and crossfade.** Swapping two `<audio>` elements on the `ended` event leaves an audible gap,
  because `ended` fires late and starting playback takes time. Pure Web Audio (`decodeAudioData` +
  `AudioBufferSourceNode`) is sample-accurate but must decode the whole track into memory
  (~100 MB float per 5-minute stereo track). MSE can be gapless only for identical containers/codecs.
  Practical players **pre-load the next track into a second element and start it early**, on a timer,
  instead of waiting for `ended`, and hide the seam with a few-ms crossfade. Crossfades are scheduled
  as `AudioParam` ramps against `audioContext.currentTime`.
- **ReplayGain 2.0.** Reference level **−18 LUFS** (EBU R128 / ITU BS.1770 measurement, kept at −18 for
  compatibility with legacy ReplayGain; R128 broadcast uses −23). Track gain equalises every song; album
  gain applies one offset per album to keep its internal dynamics. Peak values allow clipping
  prevention. Opus files are pinned to −23 LUFS (R128 gain in the Opus header). Streaming services use
  −14 LUFS (Spotify, YouTube, Tidal) and Apple Music uses −16.

### Decisions
- Scheme `resonance://` with hosts `media` (audio by **track id**, never by raw path, so the renderer
  cannot read arbitrary files) and `cover` (thumbnail cache). Manual Range handling.
- **Two alternating `<audio>` elements**, each with its own fade and ReplayGain gain nodes, merging into one
  shared EQ/master chain. The next track is pre-loaded **~20 s before the end**; a 25 ms interval timer
  (not `ended`) starts it `outputLatency` early, with a **10 ms micro-crossfade** for "gapless" and
  0–12 s equal-power curves for crossfade. Crossfade is skipped between consecutive tracks of the same
  album played in order.
- I'm calling this **near-gapless** (a few ms of possible seam, masked). A later "precise gapless" mode
  could use `AudioBufferSourceNode` for album playback. That is recorded in DECISIONS.md, not planned.
- Normalisation: ReplayGain tags when present. Otherwise the analysis worker measures integrated
  loudness, and the app derives `gain = −18 − LUFS`. Peak-limited, so gain never exceeds `1/peak`.
  A `DynamicsCompressorNode` at the end of the chain acts as a safety limiter when the EQ adds boost.

### Sources
- Electron `protocol` API (privileged schemes, `stream`): https://electronjs.org/docs/latest/api/protocol
- net.fetch local media issue: https://www.github.com/electron/electron/issues/40447 · fix PR: https://github.com/electron/electron/pull/41052
- Manual 206 Range example: https://gist.github.com/pfrazee/9200ecc8edb63c415748a9b825b67a2a
- Gapless problems with HTML audio (W3C list): https://lists.w3.org/Archives/Public/www-archive/2014Oct/0007.html
- MSE for seamless audio: https://web.dev/articles/mse-seamless-playback
- Gapless-5 (hybrid approach, crossfade tips): https://www.npmjs.com/package/@regosen/gapless-5
- Musicat discussion (limits of `<audio>` timing): https://github.com/basharovV/musicat/discussions/6
- ReplayGain (−18 LUFS, track vs album): https://wiki.hydrogenaud.io/index.php/ReplayGain · https://en.wikipedia.org/wiki/ReplayGain
- loudgain (RG 2.0 defaults, true peak): https://github.com/Moonbase59/loudgain
- EBU R128: https://tech.ebu.ch/docs/r/r128v4_0.pdf

---

## 6. Optional online enrichment

### Findings
- **Last.fm API** (user supplies an API key; read methods need only the key):
  - `track.getSimilar` (artist + track or MBID, `limit`, `autocorrect`): similar tracks with a match score.
  - `artist.getSimilar`: similar artists.
  - `track.getTopTags` / `artist.getTopTags`: tags ordered by count.
  - No published numeric rate limit. Last.fm asks for "reasonable" use, warns that several calls per
    second can get an account suspended, and returns **error 29** when rate-limited.
- **MusicBrainz**: no key; about **1 request/second per IP** on average; requests must send a
  meaningful **User-Agent** (`AppName/Version (contact)`), and generic UAs get throttled. Throttling
  returns **503**.
- **Cover Art Archive**: `https://coverartarchive.org/release-group/{mbid}/front[-250|-500|-1200]`
  answers with a **307 redirect** to archive.org. The JSON listing has `250`/`500`/`1200` thumbnail keys.

### Decisions
- Every network call goes through **one `NetClient`** in the main process, which provides:
  - the **online master switch** (off → every call fails fast with `OfflineError`);
  - a per-host token bucket (MusicBrainz 1/s, CAA 1/s, LRCLIB 1 every 350 ms in sequence, Last.fm 2/s);
  - an 8 s timeout via `AbortController`;
  - backoff that honours `Retry-After` on 429/503;
  - an `http_cache` table with per-source TTLs.
- Last.fm similar tracks/artists and tags are matched to local tracks by normalised artist + title.
  Matches feed the similarity "online" component; unmatched results are ignored (no streaming, no buying).
- Cover art lookup only when a release has no embedded/folder art and the user enabled cover fetching:
  MusicBrainz release-group search (artist + album) → CAA `front-500`.

### Sources
- Last.fm `track.getSimilar`: https://www.last.fm/api/show/track.getSimilar · `artist.getSimilar`: https://www.last.fm/api/show/artist.getSimilar · `track.getTopTags`: https://www.last.fm/api/show/track.getTopTags · REST/limits: https://www.last.fm/api/rest
- MusicBrainz rate limiting: https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting
- Cover Art Archive API: https://wiki.musicbrainz.org/Cover_Art_Archive/API

---

## 7. Local audio feature extraction

### Findings
- **essentia.js**: Essentia's C++ library compiled to WebAssembly. It has the high-level extractors we need:
  `RhythmExtractor2013` (BPM + beats + confidence), `KeyExtractor` (key, scale, strength),
  `LoudnessEBUR128`, `Danceability`, `DynamicComplexity`, plus spectral features. Works in browsers,
  Web Workers and Node. The WASM binary is ~2 MB, with 1–3 s cold initialisation. It was benchmarked
  against native Essentia and Meyda (TISMIR 2021). **License: AGPL-3.0** (the pre-trained ML models are
  CC BY-NC-ND; Resonance does not use them).
- **Meyda** (MIT): frame-level features only (RMS, energy, spectral centroid/flatness/rolloff, ZCR, MFCC,
  chroma). About 20 algorithms, no tempo or key detection.
- No published per-track speed numbers for BPM/key in a worker. The papers say to keep analysis off the
  main thread (Worker/AudioWorklet), and the practical answer is to **measure on real files**.
- **Decoding** is the real constraint in Node: pure-JS/WASM decoders lack AAC/M4A. Chromium already
  decodes mp3, flac, aac, ogg/vorbis, opus and wav via `decodeAudioData`, and `OfflineAudioContext` can
  downmix and resample. **ALAC** (Apple Lossless in .m4a) is not supported by Chromium.

### Decisions
- Feature extraction runs in a **hidden, low-priority "analysis" renderer window** (its own process,
  so the UI renderer is never touched):
  1. `decodeAudioData` decodes the file.
  2. An `OfflineAudioContext` downmixes to mono at 44.1 kHz.
  3. essentia.js runs inside a dedicated Web Worker in that window.
- Rhythm, key and spectral features use the central 60–90 s of the track; integrated loudness uses the
  whole track (only when ReplayGain tags are missing).
- Order of work: most-played and recently added first. Pauses while on battery. The window closes after
  2 min idle. Target: ≥ 1 track/s on this machine (i5-14600K), so a 20k library is analysed overnight.
  Real timings will go into this file in M6.
- **essentia.js is the default** for quality BPM/key. It sits behind a `FeatureExtractor` interface with a
  **Meyda-based fallback** (energy, centroid, MFCC, chroma, plus our own autocorrelation BPM and
  Krumhansl–Schmuckler key from chroma), so the AGPL dependency can be swapped out if the app is
  ever distributed closed-source. See DECISIONS.md.
- ALAC files are indexed and shown, but flagged "format not supported for playback" (Chromium limitation).

### Sources
- Essentia.js paper (ISMIR 2020): https://program.ismir2020.net/poster_4-18.html · TISMIR 2021 benchmark: https://reference-global.com/article/10.5334/tismir.111
- Benchmark thesis (Essentia.js vs Meyda): https://zenodo.org/records/4091073
- essentia.js docs: https://mtg.github.io/essentia.js/docs · site: https://essentia.upf.edu/essentiajs
- Essentia licensing (AGPL-3.0; models CC BY-NC-ND): https://essentia.upf.edu/licensing_information.html
- Browser BPM/key tool using essentia.js in a Worker (WASM size, init time): https://dev.to/tagmybeat/i-built-a-free-music-tool-i4l

---

## 8. Platform notes picked up along the way

- **Media keys / Windows media flyout (SMTC):** Chromium's hardware media-key handling plus
  `navigator.mediaSession` drives the Windows flyout and media keys. Call `app.setAppUserModelId(...)`
  before creating windows, or Windows may show the session as "Unknown app". Registering media keys
  with `globalShortcut` steals them from other apps and has had bugs, so it is an opt-in fallback only.
  Sources: https://web.dev/articles/media-session · https://forum.obsidian.md/t/windows-media-controls-show-obsidian-as-unknown-app/119966 ·
  https://github.com/electron/electron/pull/34594
- **better-sqlite3 in Electron:** a native module that must match Electron's ABI. Prebuilt binaries are
  published per Electron version; otherwise rebuild with `@electron/rebuild`. This machine has VS 2022 and
  Python 3.12, so a source build works too. In the packaged app it must be **unpacked from asar**.
  Sources: https://www.github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md · https://github.com/WiseLibs/better-sqlite3/issues/1111
- **electron-vite** supports `?nodeWorker` / `?modulePath` imports for `worker_threads`.
  Source: https://www.github.com/alex8088/electron-vite/blob/master/node.d.ts
- **chokidar v4+** removed glob support. Filter by extension in an `ignored` callback and use
  `awaitWriteFinish` so half-copied files are not parsed. Source: https://dev.to/43081j/migrating-from-chokidar-3x-to-4x-5ab5
