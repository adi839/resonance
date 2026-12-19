# Resonance — Architecture

Status: **M0 design, updated as milestones land (M7 and Edit tags done)**. Research behind these choices: [RESEARCH.md](RESEARCH.md).
Defaults and trade-offs: [DECISIONS.md](DECISIONS.md).

---

## 1. Processes and threads

```
┌──────────────────────────────────────── Main process (Node) ────────────────────────────────────────┐
│ app lifecycle · single-instance lock · AppUserModelId · tray · taskbar thumb buttons · power monitor │
│ windows: Main, Mini-player, Analysis (hidden)                                                        │
│ protocol resonance://media/<trackId>  (HTTP Range, 206)    resonance://cover/<hash>/<size>          │
│ DB: better-sqlite3 primary connection (WAL) · repositories · migrations                              │
│ services: library · watcher (chokidar) · history · stats · search · playlists · lyrics · settings   │
│           NetClient (online switch, pacing, timeouts, cache) → LRCLIB, Last.fm, MB, CAA, IA, ccMixter│
│ typed IPC router (zod-validated)                                                                     │
│                                                                                                      │
│   ├─ worker_thread: scanner      (walk, music-metadata, covers via sharp, palettes, own DB conn)     │
│   ├─ worker_thread: analytics    (stats + Wrapped since M4; recommender since M6; own DB conn)       │
│   └─ worker_thread: tags         (Edit tags: node-taglib-sharp; started on use, no DB conn)          │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
        ▲ IPC (contextBridge, typed)            ▲ IPC                         ▲ IPC
┌───────┴──────────── Main renderer ────────┐ ┌─┴──────── Mini renderer ──┐ ┌─┴──── Analysis renderer (hidden) ────┐
│ React UI (Zustand, Tailwind, Framer)      │ │ small always-on-top UI    │ │ decodeAudioData + OfflineAudioCtx    │
│ AUDIO ENGINE (2× <audio> + Web Audio)     │ │ mirrors player state via  │ │ pure-TS DSP (audioFeatures.ts, D147) │
│ queue/shuffle (shared core) · mediaSession│ │ main-process relay        │ │ → features + vector → main → DB      │
│ library cache (20k rows in memory)        │ └───────────────────────────┘ └──────────────────────────────────────┘
└───────────────────────────────────────────┘
```

Rules:
- **contextIsolation: true, nodeIntegration: false, sandbox: true** for every renderer. The preload exposes a
  single typed `window.resonance` object built from `contextBridge`.
- **The UI thread never does heavy work.** Scanning, stats, recommendation and tag editing run in
  `worker_threads`; feature extraction runs in a separate renderer process. The main process only runs short indexed queries
  (target < 5 ms) and never decodes audio or images.
- **The main renderer owns playback.** Web Audio lives there. It uses `backgroundThrottling: false`
  so timers keep running when the window is hidden or the mini-player is showing.
- **Workers open their own SQLite connections** (WAL mode allows one writer plus concurrent readers). Large
  writes (scan batches, neighbour caches) happen in workers inside transactions of about 500 rows.
- The renderer can only reach audio and covers through `resonance://` URLs keyed by **id/hash**, never by
  file path. Edit tags names songs by id too; main looks up their files.
- **Audio files are never written**, except by Edit tags after the user confirms (D49, D175–D184).

---

## 2. Data flow

**Startup**
1. Main opens the DB and runs migrations.
2. Main restores settings and the window, then creates the Main window.
3. The renderer requests the library snapshot (streamed in chunks of 5k rows) and the saved player state.
4. The renderer restores the queue, with the current track paused at its saved position.
5. In the background, main starts the watcher and an incremental scan, and asks the recommender to
   refresh mixes if they are older than today.

**Scan**
- The scanner walks folders and diffs `(path, size, mtime)` against the DB.
- It parses only new or changed files, then:
  - extracts covers (embedded → folder image), hashes and resizes them (sharp → 64/256/640 webp);
  - computes the palette;
  - upserts in batches, posting progress `{phase, done, total}` and deltas `{added, updated, removed}`.
- Main forwards progress (also to the taskbar progress bar) and deltas to the renderer, which patches its
  library cache.

**Watcher**
- chokidar events are debounced (1.5 s, `awaitWriteFinish`) and passed to the scanner as a work batch.
- Deletions become "missing" (soft delete).
- A missing file that reappears elsewhere with the same size, duration and tags is treated as a **move**,
  so its id, history, likes and playlist entries survive renames.

**Playback**
1. The renderer engine sets `<audio src="resonance://media/123">`.
2. Main's protocol handler looks up the path and streams the byte range.
3. The renderer's play tracker (`audio/playTracker.ts`) measures heard time with a `ListenClock` and, when a
   play ends (natural end, next/prev, picking another song, stop, quit), sends raw facts to `history.log`:
   track, start/end, ms heard, duration, end reason, context, source. Plays under 1 s are dropped. Nothing is
   sent while history is paused.
4. Main classifies the play with the shared classifier (§5.3), finds or starts the session (30 min gap),
   and inserts the event and the `track_stats` counters in one transaction (µs), then broadcasts
   `history:changed`.
5. (M6) The recommender is nudged and does an incremental update after N events.

**Stats and Wrapped** (M4)
- `stats.overview / periods / wrapped` run in the **analytics worker** (own read connection), so a 100k-event
  history never costs the main process a frame. Main forwards calls over a small RPC (id, 20 s timeout,
  restart on exit).
- The renderer refetches on `history:changed` (debounced) and keeps the previous numbers on screen while the
  next answer arrives.
- Wrapped export: the renderer sends the card's rectangle; main does `webContents.capturePage(rect)` and
  writes a PNG chosen in a save dialog (Pictures by default).

**Lyrics** (M5: `main/services/lyrics.ts`, `lyricsLocal.ts`, `main/net/lrclib.ts`)
1. A lyrics view (right panel or Now Playing) asks `lyrics.get(trackId)` when it mounts. Nothing is looked
   up for songs whose lyrics are not on screen, except the next song's, prefetched when the app is idle (D128).
2. Main resolves the request (concurrent requests for one track share one lookup):
   a. the sidecar `.lrc` (same base name, `.lrc` or `.LRC`, ≤ 512 KB), re-read every time so edits show up;
   b. the cached `lyrics` row, if it is newer than the file's tags (`fetched_at ≥ tracks.updated_at`) and
      its retry time has not passed;
   c. embedded tags, read from music-metadata's **native** frames (D131): LRC text in USLT / LYRICS / ©lyr…,
      then SYLT (ms timestamps), then plain text;
   d. LRCLIB through NetClient, when online lyrics are on: `/api/get` (artist, title, album, duration), then
      `/api/search` + `pickBest` (duration within ±2 s, simplified title). Responses are cached in
      `http_cache` (hits ~forever, misses 7 days);
   e. the best plain text found on the way.
   The answer is stored in `lyrics` with a retry time (D132); synced rows keep their plain text too. The plain
   text goes to `lyrics_fts` for search. With "Save found lyrics next to songs" on, LRCLIB synced lyrics are
   also written as a `.lrc`, never overwriting a file (D134).
3. The scanner stores local lyrics (sidecar, embedded) while it reads the tags anyway (D129), so search finds
   them before any view opens.
4. The renderer reads `engine.positionMs` on `requestAnimationFrame`; React re-renders only when the active
   line changes, and word sweeps are painted straight into the DOM (a `--p` variable per word).

**Features** (M6, D147–D149)
1. Main (`services/features.ts`) queues songs without features for the current `FEATURE_VERSION`
   (most played first, then newest; ≤ 20 min) and opens the hidden, sandboxed analysis window. It
   pauses on battery, during scans and when the setting is off.
2. The window pulls one job at a time (`analysis.next`) and fetches `resonance://media/<id>`. It decodes
   with `OfflineAudioContext.decodeAudioData`, downmixes the middle 90 s, runs `extractFeatures` and posts
   the result (`analysis.done`, zod-checked in main). It waits between songs, so a core is never pinned.
3. Main writes `audio_features`, including the 22-number similarity vector, and announces progress at
   most once a second. The window closes 4 s after the last job.

**Edit tags** (after M7, D175–D184: `main/tags/tagFile.ts`, `main/services/tagEditor.ts`,
`renderer/src/components/tags/TagEditorDialog.tsx`)
1. **Edit tags…** (song menu) or **Edit album tags…** (album card menu) opens the dialog, which calls
   `tags.read(trackIds)`. Main maps the ids to files and the **tags worker** reads them with
   node-taglib-sharp, 40 files per call: the values, which fields hold several values (D177) and a stamp
   (size + mtime).
2. The user edits. **Review changes** works out, per file, the fields that really change and lists them all
   (file name and folder, old → new). Nothing has been written yet; Back and Cancel write nothing.
3. On **Change N files**, `tags.write(items)` (zod: bounded fields, ≤ 2,000 files) joins a queue in main and
   the worker writes one file at a time (D179): stamp check → copy next to the file → edit the copy → verify
   it with node-taglib-sharp and music-metadata → stamp check → rename the copy over the original. When
   Windows won't replace the original because it is open (the song playing), the original moves aside, the
   copy is renamed in and the original is deleted.
4. Main hands the written paths to the scanner with `force`, which re-reads them like any change: the deltas
   update the library cache, search, albums, playlists and recommendations, and the songs keep their ids.
5. The renderer reloads an edited song that is playing from a new URL, at the same position; a pre-loaded
   next song is loaded again when its turn comes (D180).

**Free downloads** (after 1.1.0, D186–D195: `main/net/internetArchive.ts`, `main/net/ccmixter.ts`,
`main/services/freeDownloads.ts`, `renderer/src/components/playlists/FreeDownloadsDialog.tsx`)
1. **Find free downloads** (a playlist with songs you don't have) or **Find a free download** (a
   placeholder's menu) opens the dialog, which calls `freeDownloads.search(entryIds)`. Main keeps the
   entries that are placeholders, groups them by first artist and asks each source once per artist, both
   sources at once, each paced by NetClient: the Internet Archive's advanced search in Netlabels and the Live
   Music Archive, then the file lists of up to 6 items (or, for an artist with many concerts, a search per
   song in titles and set lists); ccMixter's query API. What has no free licence, or is restricted, is
   dropped (D187–D188), and one file per song is chosen (D189). Nothing is downloaded.
2. Each file is scored against its placeholder by the import matcher (D76): 0.60 and up are kept, the best 3
   per song. Main remembers them by key; the renderer gets titles, licences, sources and sizes, never an
   address (D191).
3. The user ticks songs (sure studio matches start ticked), reads the confirmation (each song with its
   source, licence, format and size, the folder, the total) and clicks **Download N songs**:
   `freeDownloads.start(picks)` sends `{ entryId, key }` pairs; a key from an older search is refused.
4. One file at a time: the download folder is created and added as a watched music folder;
   `NetClient.download` streams the file to a temp name in `<folder>/<artist>/<album>/` (hosts checked before
   and after redirects, ≤ 1 GiB, 30 s without data ends it); music-metadata must read it as audio of the
   expected kind; a hard link gives it its final name, never replacing a file, and the temp name goes
   (D192). Progress reaches the dialog as `freeDownloads:status` (≤ 4 a second); the dialog can be closed,
   and a toast says when the downloads are done.
5. The scanner reads the new file (`scanner.paths`). On its delta, or when the scan ends, the placeholder the
   file was picked for points at the new song (`fillPlaceholders`, by path), and the playlist plays it.

**Listen online** (after 1.2.0, D196–D200; the YouTube Music / Spotify switch after 1.3.0, D204–D206; just the
songs after 1.4.0, D208–D211; YouTube itself after 1.7.0, D223–D226:
`main/listenOnline.ts`, `shared/listenOnline.ts`, `renderer/src/stores/listenOnline.ts`,
`renderer/src/components/listen/`)
1. The panel (`OnlinePanel`, right column `rightPanel: 'online'`) opens at its own search box, under the
   service switch (`online.listenService`). A search sets the view's page to that service's search URL
   (`listenSearchUrl`), and the first one creates the view; switching service later shows the same search on
   the other one (`setListenService`).
2. The `<webview>` lives in `ListenOnlineHost`, outside the pages: it is positioned over the panel's lower part
   while the panel is open and hidden (kept, still playing) when it closes.
3. Main checks every webview before it attaches (no preload, sandbox, its own partition), keeps its pages to
   the three services and their sign-in pages (others go to the browser through `ListenOnline.toBrowser`, at
   most 3 in 10 s), grants only copying a link and full screen (D225), cancels its downloads and, while the
   feature is off, every request; on each page load of a service it inserts that service's user style sheet
   (`serviceOfPage`), which hides its own navigation and search box (D200, D206) and everything but the songs
   (on YouTube the videos), their player and its ads (D210, D211, D224). On YouTube
   Music's search page (`isYouTubeSearch`; on load and on in-page navigation) it runs `SONGS_FILTER`, which
   presses YouTube Music's own Songs filter; Spotify's searches go straight to its Songs page. A page can't
   hold the view with `beforeunload` (`will-prevent-unload`, D208). Spotify's songs don't play in the view (no
   Widevine, D205): the panel's link opens the page in the browser.
4. `media-started-playing` pauses Resonance's player and marks the view as the last player, when something in
   the view plays with sound (a muted preview doesn't, D225); Resonance's music starting pauses the view. A
   media key (`player:command` with `key: true`) goes to the last player: the service's own buttons.
5. **Get this song** (after 1.6.0, D219–D221: `renderer/src/stores/getSong.ts`,
   `renderer/src/components/listen/GetSongDialog.tsx`): the panel's button reads the song in the view from its
   media session (`nowPlayingInListen`, on that click only; not while YouTube's player shows an ad; on YouTube
   a video's title and channel made into a song, `songFromVideo`, D226), else takes the last search, and opens
   the dialog.
   *Add to playlist* creates "Songs to get" if needed, then `playlists.addMissing` → `PlaylistService.addMissing`
   (a placeholder at the end, once per title and artist) and the matcher at once (`matchPlaceholders` in the
   analytics worker), so a song the library has fills in before the dialog answers. *Find a free download*
   opens the free downloads dialog for that entry (`openFreeDownloads`); the stores go through
   `app.openStore` (D77) to the browser.

**Playlist from a folder** (after 1.2.0, D201–D202)
1. **+ → Playlist from a folder…** calls `playlists.fromFolder(null)`: main shows the folder dialog. **Library
   → Folders → Make a playlist** sends the folder shown, which main accepts only inside a music folder.
2. A folder outside the music folders is added as one (`FolderService.add`), scanned and watched.
3. `PlaylistService.fromFolder` finds the folder's playlist (`folder_path`, any case) or makes one named after
   the folder, then takes the folder's songs it hasn't taken yet (`playlist_folder_seen`), in path order.
4. When a scan or a watcher batch ends (or a delta arrives outside a scan), `syncFolders` does the same for
   every followed folder, and `playlists:changed` goes out if any song joined.

**Updates** (after 1.5.0, D213–D217: `shared/updates.ts`, `main/services/updates.ts`, `main/updater.ts`,
`renderer/src/stores/updates.ts`)
1. `createUpdater` sets up electron-updater's `NsisUpdater` for an installed copy only (its uninstaller beside
   the exe), with the feed from `resources/app-update.yml` (GitHub, adi839/resonance). It downloads and installs
   nothing by itself: `autoDownload` and `autoInstallOnAppQuit` are off, and its per-copy id header goes out
   blank. Tests get a generic feed on localhost (`updateConfigPath` in the test profile) and an install that is
   only written down.
2. `UpdateService.start()` checks 30 s after launch, then whenever `autoCheckDue` says so (every 4 h, a pending
   newer version right away, 30 min after a failure). The time of the last check and the version it saw are
   kept in `kv` (`updates`). A check runs only with the online switch and **Update automatically** on; **Check
   now** needs only the online switch. Each check has a 20 s timeout.
3. A newer version downloads into electron-updater's cache with a `CancellationToken`. 60 s without progress
   cancels it, and so does a switch going off. electron-updater checks its size and SHA-512 against
   `latest.yml`. `updates:status` reports each step (checking, downloading with its percent, ready, or why it
   failed).
4. On quit, `before-quit` saves and closes everything as before, then calls `UpdateService.quitting()`: a ready
   update runs the installer silently (`--updated /S`, plus `--force-run` after **Restart now**). It doesn't
   run after the window's `session-end` (Windows shutting down or signing out).
5. The renderer follows `updates:status` once per window (`followUpdates`): a toast when a download is ready
   and on the first launch after an update, the sidebar's **Update ready · Restart**, and Settings → Updates.

---

## 3. Database schema (SQLite, better-sqlite3)

`PRAGMA journal_mode=WAL; synchronous=NORMAL; foreign_keys=ON; busy_timeout=5000;`
Times are **UTC epoch milliseconds** (INTEGER). Local-time grouping is done in queries with `'localtime'`.
Normalised strings (`*_norm`) are lowercase, NFKD, with diacritics and punctuation stripped. They are used
for grouping and matching.

```sql
-- ───────── Library ─────────
CREATE TABLE folders (
  id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
  added_at INTEGER NOT NULL, last_scan_at INTEGER
);

CREATE TABLE artists (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort_name TEXT, name_norm TEXT NOT NULL UNIQUE,
  image_cover_id INTEGER REFERENCES covers(id)          -- best album cover, used as artist image
);

CREATE TABLE covers (
  id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE,    -- sha1 of original image bytes
  source TEXT NOT NULL CHECK (source IN ('embedded','folder','caa','custom')),
  width INTEGER, height INTEGER,
  palette_json TEXT                                     -- {vibrant, darkVibrant, lightVibrant, muted, darkMuted, lightMuted, dominant}
);

CREATE TABLE albums (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_norm TEXT NOT NULL,
  album_artist_id INTEGER REFERENCES artists(id),        -- NULL only when unknown
  group_key TEXT NOT NULL UNIQUE,                       -- title_norm + album_artist (or folder path if no album artist)
  year INTEGER, is_compilation INTEGER NOT NULL DEFAULT 0,
  cover_id INTEGER REFERENCES covers(id), added_at INTEGER NOT NULL
);

CREATE TABLE genres ( id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_norm TEXT NOT NULL UNIQUE );

CREATE TABLE tracks (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE, folder_id INTEGER NOT NULL REFERENCES folders(id),
  size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL,
  title TEXT NOT NULL, title_norm TEXT NOT NULL,
  album_id INTEGER REFERENCES albums(id),
  artist_display TEXT NOT NULL,                         -- as tagged, e.g. "A feat. B"
  track_no INTEGER, track_total INTEGER, disc_no INTEGER, disc_total INTEGER, year INTEGER,
  duration_ms INTEGER NOT NULL, bitrate INTEGER, sample_rate INTEGER, codec TEXT, lossless INTEGER,
  playable INTEGER NOT NULL DEFAULT 1,                  -- 0 for ALAC etc.
  rg_track_gain REAL, rg_track_peak REAL, rg_album_gain REAL, rg_album_peak REAL,
  cover_id INTEGER REFERENCES covers(id),
  meta_source TEXT NOT NULL DEFAULT 'tags' CHECK (meta_source IN ('tags','filename','mixed')),
  missing INTEGER NOT NULL DEFAULT 0, missing_since INTEGER,
  added_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX tracks_album ON tracks(album_id, disc_no, track_no);
CREATE INDEX tracks_added ON tracks(added_at);

CREATE TABLE track_artists (
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  artist_id INTEGER NOT NULL REFERENCES artists(id),
  role TEXT NOT NULL CHECK (role IN ('primary','featured')), position INTEGER NOT NULL,
  PRIMARY KEY (track_id, artist_id, role)
);
CREATE INDEX track_artists_artist ON track_artists(artist_id);

CREATE TABLE track_genres (
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id), PRIMARY KEY (track_id, genre_id)
);

-- ───────── Feedback ─────────
CREATE TABLE track_feedback (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  liked_at INTEGER, hidden_at INTEGER, not_interested_at INTEGER
);
CREATE TABLE artist_feedback (
  artist_id INTEGER PRIMARY KEY REFERENCES artists(id), not_interested_at INTEGER
);

-- ───────── History ─────────
CREATE TABLE sessions ( id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL );

CREATE TABLE play_events (
  id INTEGER PRIMARY KEY,
  track_id INTEGER NOT NULL REFERENCES tracks(id),
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
  ms_listened INTEGER NOT NULL, duration_ms INTEGER NOT NULL, pct_listened REAL NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('completed','partial','skipped')),
  counted INTEGER NOT NULL, early_skip INTEGER NOT NULL,
  end_reason TEXT NOT NULL,                             -- ended|next|prev|select|stop|quit
  context_type TEXT, context_id TEXT,                   -- album|playlist|artist|search|mix|radio|liked|queue
  source TEXT NOT NULL                                  -- user|autoplay|smart_shuffle|radio|mix
);
CREATE INDEX play_events_time ON play_events(started_at);
CREATE INDEX play_events_track ON play_events(track_id, started_at);
CREATE INDEX play_events_session ON play_events(session_id, started_at);
-- migration 3 (M4): local time of each play, so hour/weekday/day buckets survive time-zone and DST changes
--   ALTER TABLE play_events ADD COLUMN tz_offset_min INTEGER NOT NULL DEFAULT 0;   -- UTC offset at play time
--   CREATE INDEX play_events_counted ON play_events(counted, track_id, started_at);
--   SQL local time: LOCAL = started_at + tz_offset_min*60000; DAY = LOCAL/86400000;
--   HOUR = (LOCAL % 86400000)/3600000; WEEKDAY = (DAY + 4) % 7  (0 = Sunday)

-- denormalised counters, maintained in the same transaction as each insert
CREATE TABLE track_stats (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  play_count INTEGER NOT NULL DEFAULT 0, skip_count INTEGER NOT NULL DEFAULT 0,
  early_skip_count INTEGER NOT NULL DEFAULT 0, ms_total INTEGER NOT NULL DEFAULT 0,
  first_played_at INTEGER, last_played_at INTEGER
);

-- ───────── Playlists ─────────
CREATE TABLE playlists (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('manual','smart')),
  rules_json TEXT,                                      -- smart playlists: {match:'all'|'any', rules:[...], limit, sort}
  custom_cover_hash TEXT,                               -- NULL → 2×2 collage of the first 4 covers
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  source TEXT,                                          -- migration 6: spotify|csv|m3u|text for imported lists
  folder_path TEXT                                      -- migration 8 (D201): the folder the playlist follows
);
-- migration 6 (M7, D159): an entry remembers what the song was, so a song that isn't in the library
-- (imported, or its file went away) keeps its place as a placeholder and fills in when a file matches
CREATE TABLE playlist_entries (
  id INTEGER PRIMARY KEY,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,                                 -- renumbered on reorder (≤ 10,000 entries)
  track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,   -- NULL = placeholder
  title TEXT NOT NULL, artist TEXT, album TEXT, duration_ms INTEGER, isrc TEXT,
  added_at INTEGER NOT NULL
);
CREATE INDEX playlist_entries_order ON playlist_entries(playlist_id, pos);
CREATE INDEX playlist_entries_track ON playlist_entries(track_id);
CREATE INDEX playlist_entries_missing ON playlist_entries(playlist_id) WHERE track_id IS NULL;
-- migration 8 (D201): every song a folder's playlist has taken from the folder, so each joins once and one the
-- user removes stays out
CREATE TABLE playlist_folder_seen (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
) WITHOUT ROWID;
-- same migration: tracks.isrc TEXT (read from tags) + index, for exact matches when the source has ISRCs

-- ───────── Lyrics ─────────
CREATE TABLE lyrics (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  source TEXT NOT NULL,                                 -- lrc_file|sylt|embedded_lrc|uslt|lrclib|none
  synced TEXT, plain TEXT, has_word_timing INTEGER NOT NULL DEFAULT 0,
  instrumental INTEGER NOT NULL DEFAULT 0, lrclib_id INTEGER,
  user_offset_ms INTEGER NOT NULL DEFAULT 0,            -- per-track sync adjuster
  fetched_at INTEGER NOT NULL, retry_after INTEGER       -- negative-cache expiry
);

-- ───────── Audio features & recommender caches ─────────
CREATE TABLE audio_features (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  extractor TEXT NOT NULL, version INTEGER NOT NULL,     -- re-run when the extractor version changes
  bpm REAL, bpm_confidence REAL, key TEXT, scale TEXT, key_strength REAL,
  loudness_lufs REAL, energy REAL, danceability REAL, dynamic_complexity REAL,
  spectral_centroid REAL, spectral_flatness REAL,
  mfcc_mean BLOB, chroma_mean BLOB,                      -- Float32Array
  vector BLOB,                                           -- final normalised feature vector (Float32)
  analyzed_at INTEGER NOT NULL, error TEXT
);

CREATE TABLE track_neighbors (
  track_id INTEGER NOT NULL, neighbor_id INTEGER NOT NULL,
  score REAL NOT NULL, parts_json TEXT,                 -- {meta, co, audio, online} for "Because…" explanations
  PRIMARY KEY (track_id, neighbor_id)
) WITHOUT ROWID;

CREATE TABLE mixes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                                   -- daily|on_repeat|repeat_rewind|discover|time_capsule|recently_added
  slot INTEGER NOT NULL DEFAULT 0,                       -- Daily Mix 1..6
  title TEXT NOT NULL, subtitle TEXT, explanation_json TEXT, seed_json TEXT,
  cold_start INTEGER NOT NULL DEFAULT 0, generated_at INTEGER NOT NULL, valid_until INTEGER NOT NULL
);
CREATE TABLE mix_tracks (
  mix_id INTEGER NOT NULL REFERENCES mixes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, track_id INTEGER NOT NULL, novel INTEGER NOT NULL DEFAULT 0,
  reason_track_id INTEGER,                               -- "because you listened to X"
  PRIMARY KEY (mix_id, position)
) WITHOUT ROWID;

-- ───────── Online data ─────────
CREATE TABLE http_cache (
  key TEXT PRIMARY KEY, status INTEGER NOT NULL, body TEXT, fetched_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE external_similar (
  source TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('track','artist')),
  from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, match REAL NOT NULL,
  PRIMARY KEY (source, kind, from_id, to_id)
) WITHOUT ROWID;
CREATE TABLE external_tags (
  source TEXT NOT NULL, kind TEXT NOT NULL, entity_id INTEGER NOT NULL, tag TEXT NOT NULL, weight REAL NOT NULL,
  PRIMARY KEY (source, kind, entity_id, tag)
) WITHOUT ROWID;
-- migration 7 (M7): when an album / artist was last looked up online, so "nothing found" isn't asked again
-- for 30 days ("error": 7). Cleared with the cache.
CREATE TABLE online_lookups (
  kind TEXT NOT NULL,                                   -- cover-album | lastfm-artist
  entity_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('found','none','error')), looked_at INTEGER NOT NULL,
  PRIMARY KEY (kind, entity_id)
) WITHOUT ROWID;

-- ───────── App state ─────────
CREATE TABLE kv ( key TEXT PRIMARY KEY, value_json TEXT NOT NULL ) WITHOUT ROWID;   -- settings, player state, migrations

-- ───────── Search ─────────
-- word/prefix search, diacritics-insensitive
CREATE VIRTUAL TABLE search_fts USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, primary_text, secondary_text, lyrics,
  tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
-- substring / typo-tolerant fallback (trigram)
CREATE VIRTUAL TABLE search_tri USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, text, tokenize = 'trigram'
);
-- lyrics words (M5, migration 4), rowid = track id; search_fts.lyrics stays empty (D130)
CREATE VIRTUAL TABLE lyrics_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
```

**Search pipeline** (`main/services/search.ts`, target < 30 ms for 20k tracks), **as built in M3**:
1. Normalise `q` with `normalize()` (NFKD, diacritics removed, lowercase, punctuation → spaces).
2. FTS5 `search_fts`, every word as a prefix (`"word"*`), run **per kind inside its rowid range**
   (rowid = kind × 10⁹ + id: track 1, album 2, artist 3, genre 4):
   a. title matches only (`primary_text : (…)`), ranked by `bm25` (weights: title 10, artist/album 3, lyrics 1);
   b. any-column matches in rowid order (no ranking, stops at the limit).
   Caps: 300 tracks, 80 albums/artists, 30 genres per stage. Ranking *all* matches cost ~30 ms for generic
   words at 20k; one overall limit let albums crowd every song out (D101).
3. If fewer than 10 candidates, `search_tri` with the query's trigrams OR-ed, ranked by bm25 (substrings, typos).
4. Re-rank in memory with `shared/core/fuzzy.ts` `matchScore` (exact > prefix > word start > every word
   matched by prefix / substring / OSA typo distance (1 edit for 4–6 letters, 2 from 7) > words run together),
   over the title and over title + artist/album (× 0.85). Candidate order breaks ties.
5. Return ids grouped as top result, tracks (50), albums (20), artists (20), genres (10); the renderer maps
   them to rows. The top result prefers artist > album > genre > track on near-ties.
6. Lyrics (M5, D130): a query of ≥ 3 characters also runs against `lyrics_fts`: first as a phrase (the last
   word as a prefix when it has ≥ 2 letters), then, if that finds < 10 songs and the query has several words,
   with every word anywhere. Songs already in the song results are dropped; up to 10 remain, scored 0.4
   (phrase) or 0.3 (words) + popularity, each with its best-matching line (`matchingLine`). They come back as
   `lyrics: { id, score, line }[]` and show in their own "From lyrics" section, never as the top result.

Index maintenance (`main/db/searchIndex.ts`, runs in the scanner worker): both tables store normalised text
under the shared rowid; tracks are re-synced per scanner chunk, albums/artists/genres rewritten at the end of
a scan; scans that rewrite ≥ 2,000 existing tracks rebuild instead (≈0.2 s for 20k); segments are merged
(`optimize`, ≈80 ms) after ≥ 500 row writes. A `search.version` kv row triggers a rebuild when the index
format changes. Since M4, songs get a small popularity boost from `track_stats` (+0.012 per doubling of counted
plays, at most +0.04): it settles near-ties but never lifts a prefix match above an exact title. Lyrics have
their own `lyrics_fts` table, written by the scanner (local lyrics) and by the lyrics service
(`setTrackLyrics`) whenever stored lyrics change; index format v2 rebuilt it once.

---

## 4. IPC API (typed contract)

One contract file, `src/shared/ipc/contract.ts`, defines every channel's request/response types. The preload
builds `window.resonance` from it, and main registers handlers with zod validation. Events (main → renderer)
use `on*` subscriptions that return an unsubscribe function.

```ts
interface ResonanceApi {
  library: {
    getSnapshot(cursor?: number): Promise<{ tracks: TrackRow[]; next?: number }>; // chunked, 5k rows
    getAlbums(): Promise<AlbumRow[]>;  getArtists(): Promise<ArtistRow[]>;  getGenres(): Promise<GenreRow[]>;
    getAlbum(id: number): Promise<AlbumDetail>;  getArtist(id: number): Promise<ArtistDetail>;
    getFolderTree(): Promise<FolderNode[]>;
    folders: { list(): Promise<Folder[]>; add(): Promise<Folder | null> /* native dialog */; remove(id: number): Promise<void> };
    rescan(opts?: { full?: boolean }): Promise<void>;
    onScanProgress(cb: (p: ScanProgress) => void): Unsubscribe;
    onChanged(cb: (d: LibraryDelta) => void): Unsubscribe;          // {added, updated, removed}
  };
  player: {
    loadState(): Promise<PersistedPlayerState | null>;
    saveState(s: PlayerSave): Promise<void>;                         // queue only when changed; position every 5 s
    broadcast(s: PlayerSnapshot): Promise<void>;                     // → tray, thumbar (later the mini-player)
    onCommand(cb: (c: PlayerCommand) => void): Unsubscribe;          // from tray / thumbar / mini / global keys
    onFlush(cb: () => void): Unsubscribe;                            // main is quitting: send the final save
  };
  history: {
    log(e: PlayEventInput): Promise<void>;                           // raw facts; main classifies (§5.3)
    recent(limit: number): Promise<RecentItem[]>;                    // album/artist/genre contexts, else the song's album
    clear(): Promise<void>;
    onChanged(cb: () => void): Unsubscribe;
  };
  stats: {                                                           // all three run in the analytics worker
    overview(range: StatsRange): Promise<StatsOverview>;            // minutes, plays, series, heatmap, streaks, top 50 per kind,
                                                                     // most skipped, forgotten favourites
    periods(): Promise<WrappedPeriod[]>;                             // years and months that have plays
    wrapped(period: { year: number; month: number | null }): Promise<WrappedData>;
    exportImage(rect: ExportRect, suggestedName: string): Promise<string | null>; // capturePage → save dialog
  };
  feedback: {
    setLiked(trackId: number, liked: boolean): Promise<void>;
    hide(trackId: number): Promise<void>;
    notInterested(target: { trackId?: number; artistId?: number }): Promise<void>;
  };
  recs: {
    home(): Promise<HomeSections>;                                  // mixes + shelves, each with explanation
    radio(seed: RadioSeed, opts: { count: number; exclude: number[] }): Promise<RecItem[]>;
    smartShuffle(ctx: { trackIds: number[]; exclude: number[]; count: number }): Promise<RecItem[]>;
    similar(trackId: number, limit: number): Promise<RecItem[]>;
  };
  lyrics: {                                                          // built in M5
    get(trackId: number): Promise<LyricsResult>;                     // lines, plain text, source, offsets, miss reason
    refetch(trackId: number): Promise<LyricsResult>;                 // "Search again": skips the caches, asks LRCLIB
    setOffset(trackId: number, ms: number): Promise<void>;           // −60…+60 s; saving .lrc files is a setting (D134)
  };
  playlists: {                                                     // M7, §5.9
    list(): Promise<PlaylistSummary[]>;  get(id: number): Promise<PlaylistDetail | null>;
    create(input: PlaylistCreate): Promise<PlaylistSummary>;         // manual (optionally with songs) or smart
    update(id: number, patch: PlaylistPatch): Promise<void>;         // name, description, rules
    delete(id: number): Promise<void>;
    addTracks(id: number, trackIds: number[]): Promise<AddResult>;   // at the end; songs already there are skipped
    removeEntries(id: number, entryIds: number[]): Promise<void>;
    moveEntries(id: number, entryIds: number[], beforeEntryId: number | null): Promise<void>;
    fromFolder(folder: string | null): Promise<FolderPlaylistResult | null>;  // D201: a library folder, or null → dialog
    unfollowFolder(id: number): Promise<void>;                       // stops following; the songs stay
    chooseCover(id: number): Promise<boolean> /* file dialog */;  clearCover(id: number): Promise<void>;
    exportM3u(id: number): Promise<M3uExportResult | null> /* save dialog, .m3u8 */;
    // playlist import (§5.8): reads song lists only, never audio
    importFiles(): Promise<ImportPreview | null> /* file dialog: Spotify data JSON, CSV, M3U, TXT → matched in the worker */;
    importCommit(playlists: ImportCommitPlaylist[]): Promise<number[]>;   // after the review step
    previewRules(rules: SmartRules): Promise<RulesPreview>;          // live count while editing a smart playlist
    containing(trackId: number): Promise<number[]>;                  // marks "already there" in Add to playlist
    addMissing(id: number, song: MissingSong): Promise<AddMissingResult | null>;  // Get this song (D219): a placeholder
                                                                     // at the end, once; filled at once if the library has it
    onChanged(cb: (list: PlaylistSummary[]) => void): Unsubscribe;
  };
  search: { query(q: string): Promise<SearchResults> };            // ids by kind + top hit + tookMs (M3)
  settings: {
    get(): Promise<Settings>;  set(patch: DeepPartial<Settings>): Promise<Settings>;
    onChanged(cb: (s: Settings) => void): Unsubscribe;
  };
  features: { status(): Promise<FeatureProgress>; onProgress(cb: (p: FeatureProgress) => void): Unsubscribe };
  tags: {                                                          // Edit tags, after M7 (D175–D184)
    read(trackIds: number[]): Promise<TagFileInfo[]>;                // each file's own tags and stamp, or why not
    write(items: TagWriteItem[]): Promise<TagWriteResult>;           // only what the confirmation step showed
  };
  freeDownloads: {                                                 // free, legal downloads, after 1.1.0 (D186–D195)
    search(entryIds: number[], again?: boolean): Promise<FreeSearchResult>;  // placeholders → candidates, no addresses
    cancelSearch(): Promise<void>;
    start(picks: FreeDownloadPick[]): Promise<FreeDownloadsStatus>;  // only keys from the latest search
    cancel(): Promise<void>;  status(): Promise<FreeDownloadsStatus>;  onStatus(cb: (s: FreeDownloadsStatus) => void): Unsubscribe;
    openPage(key: string, what: 'source' | 'license'): Promise<void>; // the source's page or the licence, in the browser
    chooseFolder(): Promise<string | null>;  resetFolder(): Promise<string>;  openFolder(): Promise<void>;  // folder set in main only
  };
  listen: {                                                        // Listen online, after 1.2.0 (D196–D200, D204)
    homes(): Promise<ListenHomes | null>;                            // { youtube, spotify } (localhost mocks in tests); null: off
    openInBrowser(url: string): Promise<void>;                       // web pages only
    clearData(): Promise<void>;                                      // its cookies, cache and storage
  };
  updates: {                                                       // updates from GitHub, after 1.5.0 (D213–D217)
    status(): Promise<UpdateStatus>;  onStatus(cb: (s: UpdateStatus) => void): Unsubscribe;
    check(): Promise<UpdateStatus>;                                  // Check now (the last answer within 30 s)
    restart(): Promise<void>;                                        // close, install silently, open again
    openNotes(): Promise<void>;                                      // the release's page on GitHub, in the browser
  };
  app: {
    version(): Promise<string>;  platform: string;
    showInFolder(trackId: number): Promise<void>;                    // Explorer, file selected
    openStore(store: StoreId, query: string): Promise<void>;         // Find in store: fixed search URLs, on a click
    storage(): Promise<StorageUsage>;  clearCache(): Promise<ClearCacheResult>;   // Settings → Storage (§5.11)
  };
  online: { status(): Promise<OnlineStatus>; onStatus(cb: (s: OnlineStatus) => void): Unsubscribe };  // §5.10
  window: { setMini(on: boolean): Promise<void>; isMini(): Promise<boolean>; onMini(cb: (mini: boolean) => void): Unsubscribe };
}
```

Analysis window channels (`analysis:nextJob`, `analysis:result`) are internal and are not exposed to the
main UI's preload.

---

## 5. Core modules (pure TypeScript, unit-tested, shared by all processes)

### 5.1 Queue (`shared/core/queue.ts`)
```ts
interface QueueState {                     // as built in M2
  context: { type: ContextType; id: string; name: string; trackIds: number[] } | null; // original order
  order: number[];          // permutation of context indices (identity when shuffle is off)
  cursor: number;           // position in `order` of the last context track played (-1 = none yet)
  priority: QueueItem[];    // "Play next" items go to the head, "Add to queue" items go to the end
  autoplay: QueueItem[];    // radio tracks after the context ends (filled by M6)
  current: QueueItem | null;// {uid, trackId, origin: 'context'|'priority'|'autoplay', index?, ctx?}
  history: QueueItem[];     // played, newest last, capped at 500; queued items tagged with the context they played in
  shuffle: boolean; repeat: 'off'|'all'|'one';
  seed: number; pass: number; // shuffles are reproducible from (seed, pass, context)
  playId: number;           // bumps whenever the current track must (re)start
  ended: boolean;           // nothing left: playback stopped, parked on the first track
  nextUid: number;
}
// M6 adds smart-shuffle inserts (keyed by `order` position, re-generated per pass).
```
All operations are pure `(state, action, env) → state`: `playContext`, `next(auto|user)`, `prev(positionMs)`,
`jumpToContext`, `jumpToPriority`, `playNext`, `addToQueue`, `reorderPriority`, `removePriority`,
`removeUpcoming`, `clearPriority`, `setShuffle`, `setRepeat`, `appendAutoplay`. `env` gives artist/album keys
and playability (from the in-memory library). `peekNext` returns what an automatic advance would play, so the
engine can pre-load it for gapless playback.

- **next**:
  1. Repeat-one plus an automatic advance → replay the current track (a user "next" still advances).
  2. Otherwise, if `priority` is non-empty, pop its head.
  3. Otherwise play the smart insert for this position, if any.
  4. Otherwise move `cursor + 1`.
  5. At the end of the context: repeat-all wraps (a fresh shuffle pass, whose first track is never the
     last track or its artist); otherwise autoplay asks `recs.radio`, or playback stops.
- **prev**: if the position is > 3 s, restart the track. Otherwise step back through what played in *this*
  context (queued songs included); with no such history, go to the previous track in the context's order;
  otherwise restart. (Start an album at track 2, press previous: track 1, never a song from an earlier context.)
- **jumpToPriority** skips the songs queued before the chosen one (like Spotify).
- **setShuffle(true)**: keep the current track; the new `order` is `[current, ...artistSpread(rest)]`.
  **setShuffle(false)**: `order` becomes the identity, and `cursor` moves to the current track's original
  index. Both orders are derivable, and the original is always kept.
- "No repeats until the whole context has played" follows from `order` being a permutation, with one pass
  per cycle.

### 5.2 Shuffle (`shared/core/shuffle.ts`)
`artistSpread(items, rng, { artistKey, albumKey, jitter = 0.2 })`:
1. Group by primary artist.
2. Inside each group, spread by album (the same algorithm, recursively), so an artist's songs from one
   album are not adjacent.
3. For a group of `n`, `spacing = 1/n` and `offset = rng() * spacing`. Item `i` goes to
   `pos = offset + i * spacing + (rng()*2 - 1) * jitter * spacing`, clamped to [0, 1).
4. Merge all groups by sorting on `pos` (ties broken by `rng`).
5. **Repair pass**: for each adjacent same-artist pair, swap the second item with the nearest later item
   whose artist differs from both of its new neighbours (bounded to O(n·k)).
6. **Freshness pick**: produce 4 candidates and keep the one with the fewest "recently played" tracks in
   its first 10 slots.

Seeded PRNG: `mulberry32`.

### 5.3 Play classifier (`shared/core/playClassifier.ts`)
`classify({ msListened, durationMs, endReason }) → { counted, outcome, earlySkip, pct }`, with
`threshold = min(30_000, 0.5 × duration)`. `msListened` accumulates real playing time (seeking does not
add listened time). Skipped = next/prev/select before the threshold (early skip < 10 s); completed = counted and
(natural end or ≥ 90 %); stop or quit before the threshold = partial, not a skip. Since M4 it runs in **main**
(`history.log`), so a buggy or old renderer can't write inconsistent outcomes.

**ListenClock** (`shared/core/listenClock.ts`): adds only forward position progress the wall clock can account
for (`0 < Δpos ≤ Δwall + 250 ms`), so seeks, stalls and sleep never count; `rebase()` after a seek; `finish()`
adds a tail of ≤ 300 ms. The renderer samples it every second while playing and on every engine event.

### 5.4 LRC parser (`shared/core/lrc.ts`)
`parseLrc(text) → { meta, offsetMs, synced, lines: { timeMs, text, words?: { timeMs, text }[] }[], plain,
hasWordTiming }`. It handles:
- multiple timestamps per line;
- the `mm:ss`, `mm:ss.xx`, `mm:ss.xxx` and `mm:ss:xx` timestamp forms;
- `[offset:±n]`;
- `<mm:ss.xx>` word tags;
- BOM and CRLF line endings;
- blank (instrumental) lines;
- lines in unsorted order;
- plain text with no timestamps (→ unsynced).

`findActiveLine(lines, t)` uses binary search. `lyricTime(position, fileOffset, userOffset)` and
`lineStartPosition` apply both offsets with the LRC sign (+ = lyrics sooner, D133); `fromSylt` turns SYLT
frames into lines; `toLrc` writes the `.lrc` files saved next to songs.

### 5.5 Filename fallback (`shared/core/filenameParser.ts`)
- Patterns: `Artist - Title`, `01 - Artist - Title`, `01. Title`, `Artist - Album - 01 - Title`, and
  `Artist – Title` (en dash).
- Strips `[Official Video]`, `(Lyrics)` and similar suffixes.
- Folder fallback for album/artist (`…/Artist/Album/01 Title.mp3`).

### 5.6 Artist splitting (`shared/core/artists.ts`)
- Uses music-metadata's multi-value `artists` when present.
- Otherwise splits on `;`, ` / `, `feat.`, `ft.`, `featuring` and `(with …)`.
- **Never splits** on `&`, `,` or ` x `, which would break band names such as "Simon & Garfunkel".
- Featured artists come from the artist field or the `(feat. X)` part of the title.

### 5.7 Recommender (`shared/core/recommender/*`, executed in the recommender worker)
- **affinity.ts**: per track,
  `A = Σ_events w(e) · 2^(−Δt / 21 days) + 3·liked − (hidden ? ∞ : 0)`.
  - Event weights: `w = 0.5 + 0.5 × pct` for a counted play, `−0.4` for a skip, `−1.0` for an early skip.
  - The total is multiplied by `(0.6 + 0.8 × completion rate)`.
  - Artist and genre affinity are the √-damped sums of their tracks' affinities.
- **cooccurrence.ts**: counts pairs within the same session at distance ≤ 3, weighted 1/d. Score is
  **NPMI**, clipped to [0, 1], with a minimum co-count of 2 and context-distribution smoothing α = 0.75.
- **similarity.ts**:
  `S = Σ wᵢ·sᵢ / Σ wᵢ` over **available** components.
  - Weights: meta 0.30, co 0.35, audio 0.25, online 0.10.
  - meta = same artist 0.6 / same album artist 0.4 / genre Jaccard / `exp(−|Δyear| / 5)`.
  - audio = cosine over z-scored features. BPM is octave-folded; key is placed on the circle of fifths
    as sin/cos.
  - The top 50 neighbours per track are cached in `track_neighbors`, together with the parts behind
    each score.
- **kmeans.ts**: k-means++ with a seeded RNG; k ∈ [2, 6] is chosen by silhouette.
- **mixes.ts**:
  - **Daily Mixes**: cluster the top 300 tracks by affinity. Each mix is ~50 tracks: 60% favourites from
    the cluster, 40% neighbours with ≤ 2 plays, 15% of all picks novel. No duplicates; artist cooldown
    of 3. Seeded by date, so mixes stay stable for the day.
  - **On Repeat**: most played in the last 30 days.
  - **Repeat Rewind**: once loved, no plays in 60+ days.
  - **Discover in your library**: never or rarely played tracks, ranked by similarity to the top 50
    favourites and diversified with MMR λ = 0.7.
  - **Time capsule**: a decade the user loves, rotating daily.
  - **Recently added**.
  - **Cold start** (< 20 counted plays): metadata + audio clusters only, flagged `cold_start = 1` in the UI.
- **radio.ts**: `radio()` scores candidates as `0.4 × similarity to the last songs + 0.6 × similarity to the
  seeds` (anchored, D153). It samples among those ≥ 0.5 × the best score, with weights
  `score² × freshness × artistCooldown × taste` and ε = 0.15 exploration. The caller passes the exclude
  list, so a station never repeats a track. `recommendForSet()` ranks songs similar to a whole set
  (Smart Shuffle, D155).
- Neighbour lists are computed in memory by the worker (`NeighborCache`, 80 per seed, rebuilt when the
  library or feedback changes); `track_neighbors` stays empty.
- **Where the results go** (M6): `RecommenderService` in the analytics worker answers `recs:home`,
  `recs:mix`, `recs:radio`, `recs:smartShuffle` and `recs:similar`. Mixes are stored in `mixes` /
  `mix_tracks` until local midnight (D150). The renderer's `stores/recs.ts` watches the queue and tops
  up autoplay (D154) and Smart Shuffle picks (D155) in the background; nothing waits on it.

### 5.8 Playlist import matching (`shared/core/playlistMatch.ts`, `shared/core/importParsers.ts`)
Turns an external song list into a local playlist. **Only titles, artists, albums, durations and ISRCs are
read; Resonance never downloads audio from these services and never calls download tools** (D72). Free,
legal downloads from other sources are a separate feature (§5.12).
- **Sources** (parsers return `{ title, artist?, album?, durationMs?, isrc?, externalId? }[]` per playlist):
  - Spotify **account-data export** (JSON files from Spotify's privacy "Download your data"; playlist
    name + song/artist/album per item; key names taken from the export's "Read Me First" file, parser
    tolerant to variants) — works fully offline.
  - **CSV** with a header row (e.g. Exportify-style `Track Name, Artist Name(s), Album Name, Duration (ms), ISRC`);
    columns detected by header name.
  - **M3U/M3U8** `#EXTINF` lines and **plain text** `Artist - Title` lines.
  - *Postponed (D161):* **Spotify account** (optional, online): Web API with the user's own Client ID, OAuth PKCE in the system
    browser, loopback redirect `http://127.0.0.1:<port>/callback`, read-only scopes
    `playlist-read-private playlist-read-collaborative`, `GET /playlists/{id}/items` (paged). Spotify's
    Development Mode rules (Feb 2026) apply: the Client ID owner needs Premium, at most 5 users, and only
    playlists the user owns or collaborates on are readable. Re-check the API before building (M7).
  - *Postponed (D161):* **YouTube Music / YouTube links** (optional, online): YouTube Data API v3 with the user's own API key,
    `playlistItems.list` (50 items per call), public/unlisted playlists. Video titles are cleaned with the
    filename parser (§5.5); an `Artist - Topic` channel name gives the artist.
- **Normalisation**: §normalize + strip junk (`(Official Video)`, `[Lyrics]`, `- Remastered 2011`,
  `(feat. X)` → moved to credits). **Version words must agree** (live, acoustic, remix, instrumental,
  demo, edit, extended): a studio track never silently stands in for a live one.
- **Score** (0–1): ISRC equal → 1. Otherwise title similarity (trigram Dice on normalised titles)
  × artist agreement (any credited artist matches) + duration term (±3 s bonus, > 15 s penalty)
  + small album bonus. A title similarity below 0.7 caps the score at 0.55, so another song by the same
  artist is never offered (D162). The matcher (`main/services/playlistMatcher.ts`) runs in the analytics
  worker and indexes the library once per run (ISRC, path, exact titles, title words, artists), so a large
  import never touches the UI thread.
- **Thresholds**: ≥ 0.85 matched automatically · 0.60–0.85 → **review** (the user picks a candidate or
  leaves the song missing) · < 0.60 → **missing**.
- **Missing items stay in the playlist** as placeholders at their position (§5.9). After every scan the
  matcher re-runs over the placeholders of all playlists, so a song appears as soon as its file is added
  to a watched folder.
- **Find in store**: a placeholder's menu offers search links (Bandcamp, Qobuz, 7digital, Apple Music,
  Amazon Music) opened in the browser on a click. No scraping, no affiliate links.
- File import makes no network calls. When the account/API paths are added, their calls go through
  NetClient and their credentials are stored with Electron `safeStorage` (DPAPI on Windows, D79).

### 5.9 Playlists and smart playlists (`main/services/playlists.ts`, `main/services/smartRules.ts`)
- **Manual** playlists are `playlist_entries` rows in `pos` order (≤ 10,000). Adding skips songs already in
  the list (`AddResult` says how many); moving renumbers the entries; a custom picture is stored like any
  cover (`CoverStore.storeImage`, source `custom`), otherwise the art is a 2×2 collage of the first covers.
- **Placeholders** are entries with `track_id IS NULL`, i.e. imported songs you don't have; the entry's own
  title, artist, album, length and ISRC describe them. After each scan main asks the analytics worker to
  match them (`matchPlaceholders`) and fills those that match (ISRC, path, or ≥ 0.85). A song whose file goes
  away keeps its entry: tracks are soft-deleted and moves are detected (D17), and `ON DELETE SET NULL` turns
  an entry into a placeholder if a track row is ever removed.
- **Smart** playlists store `SmartRules` in `rules_json`. `compileRules` turns them into one parameterised
  `SELECT` over tracks, albums, play stats, audio features (BPM) and likes: text rules use the `*_norm`
  columns, artists and genres use `EXISTS`, "not in the last N days" includes NULL, and the order/limit come
  last ("Random" orders by a hash seeded with the day). A smart playlist is evaluated when opened; sidebar
  counts are cached for 60 s; the editor shows a live count (`previewRules`).
- **Export** (`toM3u`): `#EXTM3U` + `#EXTINF:<secs>,<artist> - <title>` + absolute path per song, CRLF,
  UTF-8; placeholders are counted, not written.
- **From a folder** (D201): a manual playlist with `folder_path` set takes every song under that folder
  (`substr(lower(path), …)` against the folder plus a separator, so "Road Trip Two" isn't inside "Road Trip"),
  sorted with a numeric collator, and records each in `playlist_folder_seen`. `syncFolders` runs after scans
  and watcher batches; `unfollowFolder` clears both.
- Every change broadcasts `playlists:changed` with the summaries; the renderer store feeds the sidebar, the
  Library "Playlists" tab, search and the "Add to playlist" menus.

### 5.10 Online enrichment (`main/services/enrichment.ts`, `main/net/coverArt.ts`, `main/net/lastfm.ts`)
Two background jobs, both behind the online master switch. They start 20 s after launch, after every scan
and when the online settings change, never while a scan runs, and report their state (`online:status`,
throttled to 500 ms) to Settings.
- **Covers** (D169): albums with no cover and present songs (≤ 1,000 per run, skipping ones looked up in the
  last 30 days) → MusicBrainz `release-group/?query=releasegroup:"…" AND artist:"…"` → `pickReleaseGroup` →
  Cover Art Archive `release-group/<id>/front-500` (`NetClient.getBytes`: `image/*`, ≤ 10 MB) →
  `CoverStore.storeImage(…, 'caa')` → `albums.cover_id`, and the album artist's picture when they have none.
  The album's songs are announced as `library:changed { updated }` in batches of 50. A rescan keeps a `caa`
  cover unless the files bring their own (`albumCoverYear`).
- **Last.fm** (D168): artists by plays (≤ 2,000) → `artist.getSimilar` (limit 100, autocorrect) +
  `artist.getTopTags` → `external_similar` / `external_tags` (source `lastfm`), replacing the artist's old
  rows in one transaction. kv `external.version` is bumped every 25 artists and at the end; the recommender
  rebuilds its similarity model when it changes (artist similarity and shared tags × 0.6 form the
  "online" part of D39).
- **Failures**: offline → the run stops and nothing is remembered; 429/503 with Retry-After → the job
  sleeps (≤ 10 min); a key Last.fm rejects (error 10/26 or HTTP 403) → `invalidKey` until the key changes;
  anything else marks the item `error` in `online_lookups` (asked again after 7 days).

### 5.11 Storage (`main/services/storage.ts`)
- `usage()`: the cover files (`<sha1>_<size>.webp`) in the covers folder, an estimate of online data
  (`http_cache`, lyrics from LRCLIB and "not found" markers, Last.fm rows, lookups) and the database + WAL.
- `clear()` (D170): one transaction deletes the online data and the cover rows nothing uses (no track,
  album, artist or playlist); their files are deleted, and so are files that have no row. `CoverStore.store`
  re-checks that a cover row still exists before reusing a hash it saw earlier.

### 5.12 Free downloads (`shared/freeDownloads.ts`, `main/net/internetArchive.ts`, `main/net/ccmixter.ts`, `main/services/freeDownloads.ts`)
Songs a playlist is missing, from sources whose licence allows a free download and that need no key
(D186–D195). Behind **Settings → Online features → Free downloads for missing songs** (default on, nothing
is sent before a click) and the master switch.
- **Licences** (`freeLicenseName`): a creativecommons.org licence (BY, BY-SA, BY-NC, BY-ND, BY-NC-SA,
  BY-NC-ND, Sampling+, NC Sampling+, any version) or public domain (CC0, the mark); the old Sampling licence,
  other hosts and anything unparseable are refused.
- **Internet Archive** (D187): only items in `netlabels` (a free licence is required) or `etree` (the Live
  Music Archive; a stated licence must be free); never `stream_only`, access-restricted, `78rpm`,
  `georgeblood` or `great78` items, nor private files. Identifiers and file names are checked before they go
  into a URL (no `..`, no backslashes).
- **ccMixter** (D188): uploads with a free licence; only audio files hosted on ccMixter itself.
- **Choice of file** (D189): one per song: the item's own MP3/Ogg/Opus/AAC, then the archive's VBR MP3,
  other MP3s, Ogg; FLAC last, or first with *Prefer lossless files*. A song uploaded twice keeps the better
  copy. Shorten, WAV, AIFF and ALAC are never picked.
- **Matching** (D190): the import matcher; ≥ 0.85, a studio recording and not a part of the song (a
  cappella, stems, remix…) is ticked; live recordings are labelled.
- **Saving** (D192): see §2. A download is written under a temp name like Edit tags' copies
  (`Song.resonance-tmp-1a2b3c4d.mp3`), which the scanner and watcher never index, and deleted on failure and
  at quit.

---

## 6. Audio engine (renderer, `renderer/src/audio/`)

```
<audio A> → MediaElementSource → normA(Gain) → fadeA(Gain) ┐
                                                             ├→ preamp(Gain) → EQ: 10×Biquad (31 Hz lowshelf … 16 kHz highshelf, peaking Q 1.41 between)
<audio B> → MediaElementSource → normB(Gain) → fadeB(Gain) ┘    → volume(Gain) → analyser → destination
                                                                                              (or, with several output devices ticked, one tap per device (D228):
                                                                                               analyser → delay → MediaStreamDestination → <audio> + setSinkId)
```
**Built in M2:** both decks, their fade gains, volume and analyser (`deck → fade → volume → analyser`), the
pre-load, the 25 ms scheduler, gapless hand-over (standby started 35 ms early under a 10 ms micro-fade) and
equal-power crossfade (driven by `playback.crossfadeSec`, default 0; its slider is in Settings → Playback since M7). The store calls
`engine.setNext({ trackId, allowCrossfade })` after every queue change; the engine emits `advance` after a
hand-over and `ended` when the standby wasn't ready (the store then loads the next track).
**Added in M7:** each deck's normalisation gain (`setNext({ trackId, allowCrossfade, gainDb })`, from
`normalizationGainDb`, D158), the pre-amp and the 10-band EQ (D157). There is **no limiter**: the pre-amp
leaves headroom for the largest EQ boost and normalisation never boosts past a tagged peak, so the chain
can't push a full-scale song into clipping; with the EQ off every band and the pre-amp are at unity.
`allowCrossfade` is false between songs of one album played in order (D164).
- `engine.ts` is a state machine that tracks the **active** and **standby** decks. It:
  - pre-loads the next track ~20 s before the end;
  - runs a 25 ms scheduler to start the standby deck early;
  - swaps the decks;
  - emits `timeupdate`, `trackStarted` and `trackEnded(reason, msListened)` events to the Zustand
    player store.
- Crossfade uses equal-power `setValueCurveAtTime`; gapless uses a 10 ms micro-fade.
- Volume uses a perceptual (cubic) curve. Mute ramps over 30 ms, so there are no clicks.
- `mediaSession.ts` handles:
  - metadata, with artwork as a data URL of the 512 px cover;
  - `setPositionState`;
  - action handlers for play, pause, previoustrack, nexttrack, seekto, seekbackward/forward and stop.
- The visualizer (`components/nowplaying/Visualizer.tsx` + `shared/core/spectrum.ts`) reads the AnalyserNode
  (`fftSize` 2048) in rAF, capped at ~60 fps: 64 log-spaced bands (40 Hz–16 kHz), peak bin per band with a
  slight treble tilt, fast attack / slow release, drawn on a canvas in the accent colour. After a pause the
  bars fall and the loop stops. It is off on battery (`navigator.getBattery()`), when reduced motion is
  preferred, or when the visualizer setting is off (D55); the same rule pauses the Now Playing cover drift.
- Error handling: a decode/network error on a deck marks the track `unplayable` for the session and skips
  to the next track.
- **Output devices** (after 1.8.0, D228–D231: `shared/core/audioOutputs.ts`, `audio/outputDevices.ts`,
  `components/settings/OutputDevices.tsx`): `playback.outputs` holds the devices ticked in Settings. With none, the
  analyser goes to the context's own output (the system default); with one, the context's `setSinkId` moves it
  there; with several, the context's own output goes to one of them (`clockOrder`: the one that has it, else a
  device that isn't Bluetooth, else the first) through a `DelayNode`, and the analyser feeds one tap per other
  device (a `DelayNode`, a `MediaStreamAudioDestinationNode` and an `<audio>` whose `setSinkId` is that device;
  a stopped stream is started again, `healTap`). Changes are incremental: streams that stay are kept. `setOutputs`
  → `applyOutputs` (serial: a newer run drops an older one) resolves the saved choices against
  `enumerateDevices` (`resolveOutputs`: by id, else by name; the same hardware once; unplugged ones kept apart),
  keeps the streams that stay, opens the new ones together, and publishes an `OutputState` (`outputs` event) that
  Settings shows. A delay alone changes in place; `devicechange` re-resolves. Listen online's own sound isn't
  routed (it plays on the default device).
- **Edit tags** (D180): `engine.refresh(trackIds)` bumps a per-song URL version
  (`resonance://media/<id>?v=<n>`), clears a standby deck that holds an edited song, and reloads the active
  deck at the same position, playing or paused, because the audio sits at other offsets in the new file.

---

## 7. Renderer UI

- **Layout**: CSS grid. Collapsible sidebar (64/280 px), main scroll area, toggleable right panel
  (Queue / Lyrics / Info, 360 px), and a 88 px player bar.
- **Routing**: React Router (hash history), wrapped in `AnimatePresence` for page transitions. Pages and
  overlays that are not on the first screen (Stats, Settings, Onboarding, Now Playing, Wrapped) are separate
  chunks, preloaded when the app goes idle.
- **Stats** (M4): custom SVG charts (`components/stats/`): columns for minutes over time, a 7×24 heatmap with
  a five-step accent ramp and legend, top lists, most skipped, forgotten favourites. Every chart has a
  hover/keyboard tooltip and a table view. **Wrapped** (`components/wrapped/`) is a full-screen story of 9:16
  cards (intro collage, minutes, genre, artist, top 5, song, top 5, listening clock, discoveries, summary) that
  advances every 7 s; each card exports as a PNG.
- **Lyrics** (M5, `components/lyrics/LyricsView.tsx`, `stores/lyrics.ts`): one view in two sizes, used by
  the right panel's Lyrics tab and by Now Playing (lyrics beside the cover when the song has some; Ctrl+L
  toggles them). The active line sits 35 % from the top, big and bright; other lines dim and blur with
  distance. Wheel, touch, scroll keys, the scrollbar or keyboard focus pause auto-scroll, which resumes 3 s
  later; clicking a line seeks there. Word-timed LRC sweeps word by word. The footer shows the source, a
  0.1 s step offset adjuster and "Search again". The panel's view unmounts while Now Playing covers it.
- **State** (Zustand stores):
  - `player` (engine state, current, time);
  - `queue` (the shared core reducer);
  - `library` (normalised maps: tracks/albums/artists, plus derived sort indexes);
  - `ui` (panels, theme, dialogs);
  - `settings`.
  Selectors keep re-renders narrow; `currentTime` lives in its own store slice, updated at 4 Hz for the
  UI (lyrics read it at rAF rate straight from the engine).
- **Lists**: TanStack Virtual for every track list (row height 56 px, overscan 10). `@dnd-kit` handles
  queue and playlist reordering and dragging tracks onto sidebar playlists.
- **Components**: Radix UI primitives (Dialog, ContextMenu, DropdownMenu, Slider, Tooltip, Switch, Tabs)
  styled with Tailwind; lucide icons plus custom sparkle and EQ-bars SVGs.
- **Theme**:
  - CSS variables for tokens; dark default, light alternative.
  - Dynamic colour (M3, `lib/dynamicColor.ts`, maths in `shared/core/color.ts`): the playing album's
    palette sets `--np-hero`, `--np-hero-2`, `--accent`, `--accent-fg` inline on `<html>`; they are
    `@property`-registered colours with a 600 ms transition on `:root`, so gradients and accents morph
    between covers. Page headers keep their own `--hero` (the page's album).
  - Every cover colour is moved in lightness only as far as needed for **WCAG AA**: hero ≥ 4.5:1 and
    hero-2 ≥ 7:1 with the theme's text colour, accent ≥ 4.5:1 on the page background, accent text black or
    white. Grey covers keep the theme accent. Recomputed when the theme changes (D96–D98).
- **Typography**: Inter Variable (bundled via `@fontsource-variable/inter`, so it works offline), with
  the display optical size used for big numbers.
- **Pages**: Onboarding, Home, Search (Ctrl+K palette and full page), Library (Tracks / Albums / Artists /
  Genres / Folders), Album, Artist, Playlist, Liked Songs, Stats, Wrapped (full-screen story),
  Now Playing (full-screen), Settings.
- **Playlist import** (M7): an "Import playlists" dialog with three tabs — *From a file* (drop a Spotify
  data export, CSV, M3U or text), *From a link* (YouTube Music / Spotify), *Spotify account* (connect,
  pick playlists). A summary follows ("42 matched · 5 to review · 3 missing"), then a review screen
  (accept / pick another / ignore). Imported playlists show their source and "42 of 50 available";
  missing songs appear greyed at their position with a "Find in store" menu.
- **Free downloads** (after 1.1.0, D190): a playlist with songs you don't have shows **Find free
  downloads**; the dialog searches, lists what it found (licence, source, Live tag, size; other versions in a
  menu; a count of songs with nothing found), asks to confirm the list and the folder, then shows progress
  and what failed and why. A placeholder's menu has **Find a free download** above *Find in store*.
- **Listen online** (after 1.2.0, D196–D200): the right column's fourth panel: Resonance's search box and
  buttons over the service's pages, a start screen with the last searches, a "didn't load" state with *Try
  again*; the globe in the player bar and the sidebar item open and close it. After 1.3.0 (D204–D205): the
  **YouTube Music / Spotify** switch above the search box, and on Spotify a note with *open this page there*.
  After 1.7.0 (D223–D226): **YouTube** joins the switch, with just the videos and full screen; *Get this song*
  becomes an icon beside the three services.
  After 1.4.0 (D210–D211): only the songs show, with the player and its ads. After 1.6.0 (D219–D221): **Get
  this song** beside the switch: a dialog with the song's title and artist (from the song playing in the panel)
  and a playlist; after *Add to playlist*, *Find a free download* and five stores, or "You already have this
  song".
- **Updates** (after 1.5.0, D213–D217): Settings → Updates has the **Update automatically** switch, a line
  saying where things stand (up to date and when it checked, downloading with its percent, ready, or why it
  failed), **What's new**, and **Check now** or **Restart now**. A ready update also shows above Settings in the
  sidebar (**Update ready · Restart**), with one toast when it becomes ready and one on the first launch after
  an update.
- **Playlist from a folder** (after 1.2.0, D201): *+ → Playlist from a folder…*, *Make a playlist* / *Open its
  playlist* in Library → Folders, and on the playlist page "Follows the folder …" with *Show the folder* and
  *Stop following the folder* in its menu.
- **Edit tags** (after M7, D178): a two-step dialog. The form shows the file's own tags (an album edit
  shows the shared fields; "Several values" where the songs differ); the confirmation lists every file that
  will change with each change, old → new, and only its button writes.
- **i18n**: `src/shared/i18n/en.ts` holds every string, with typed keys. `t(key, vars)` handles
  interpolation and plurals via `Intl.PluralRules`, which already supports Romanian's one/few/other forms.

---

## 8. Windows integration (main)

- `app.requestSingleInstanceLock()`: a second launch focuses the existing window (and later opens files
  passed in argv).
- `app.setAppUserModelId('app.resonance.player')`, so the Windows media flyout shows "Resonance".
- Taskbar: `setThumbarButtons([prev, play/pause, next])` (re-applied when the play state changes and after
  show/restore, since Windows drops them when the taskbar button is re-created), plus `setProgressBar` during
  scans. Thumbar and tray icons are rendered from SVG with sharp at startup (100/150/200 %), so the repo holds no
  binary icons (`main/desktop.ts`).
- Quit: the window's `close` (and `before-quit` for tray → Quit) sends `player:flush`, waits up to 800 ms for
  the renderer's final save, then closes.
- Tray: play/pause, next, prev, show and quit in a context menu; left click toggles the window. Closing to
  the tray is a setting.
- Media keys: through SMTC/mediaSession by default; the `globalShortcut` fallback is an opt-in setting.
- Battery state: the renderer reads `navigator.getBattery()` directly (visualizer, cover drift); `powerMonitor`
  remains the plan for main-side throttling (analysis, M6).
- Mini player (`main/miniPlayer.ts`, D167): the main window itself switches to a compact mode, so the one
  audio engine keeps playing with no hand-over. Entering: the renderer swaps to `MiniPlayer` first; 60 ms
  later main saves the normal bounds, sets the size limits (240×220–640×640), moves the window to its
  remembered place (or the bottom-right of the work area), sets `setAlwaysOnTop(true, 'floating')` and
  shrinks the caption-button overlay to 32 px. Leaving runs the same steps backwards, main first and the
  renderer 60 ms later. In mini mode the window's close button returns to the full window; the bounds are
  saved in kv `ui.miniBounds` and checked against the connected screens.

---

## 9. Module layout

```
resonance/
├─ docs/       BRIEF.md · RESEARCH.md · ARCHITECTURE.md · DECISIONS.md
├─ build/      icon.ico · icon.png (tray and thumbar icons are drawn from SVG at startup)
├─ scripts/    make-fixtures.mjs · make-icon.mjs · smoke.mjs (end-to-end) · scale.mjs (20,000 songs)
├─ electron.vite.config.ts  electron-builder.yml  package.json  tsconfig.*.json  vitest.config.mts
└─ src/
   ├─ shared/                      # pure TS, no Electron/DOM imports
   │  ├─ ipc/contract.ts           # every channel, request and event type
   │  ├─ types.ts  settings.ts  playlists.ts  online.ts  analysis.ts  tags.ts (Edit tags: fields, limits, diffs)
   │  │  freeDownloads.ts (free downloads: types, limits, licences, safe file names)
   │  │  listenOnline.ts (Listen online: its pages, search URLs, partition)
   │  │  updates.ts (updates: status, versions, the schedule)
   │  ├─ core/  queue  shuffle  playClassifier  lrc  filenameParser  artists  normalize  fuzzy  palette  color
   │  │         spectrum  audioFeatures  audioDsp  audioFormats  listenClock  localTime  playlistMatch  importParsers
   │  │         recommender/ affinity  cooccurrence  similarity  kmeans  mixes  radio
   │  └─ i18n/  en.ts  index.ts
   ├─ main/
   │  ├─ index.ts (wiring)  windows.ts  desktop.ts (tray, thumbar, media keys)  miniPlayer.ts  protocol.ts  paths.ts
   │  │  listenOnline.ts (the webview's guard and style sheet)  updater.ts (electron-updater, set up)
   │  ├─ db/  connection.ts  migrations.ts  libraryRepo.ts  searchIndex.ts
   │  ├─ ipc/  router.ts  schemas.ts (zod)
   │  ├─ scan/  scanner.ts  walk.ts  metadata.ts  covers.ts  writer.ts  messages.ts   (inside the scanner worker)
   │  ├─ tags/  tagFile.ts (node-taglib-sharp: read, safe write, verification; inside the tags worker)
   │  ├─ services/  folders  watcher  scannerController  settings  playerState  history  stats  analytics  search
   │  │             lyrics  lyricsLocal  feedback  features  recommender  playlists  smartRules  playlistMatcher
   │  │             enrichment  storage  tagEditor  freeDownloads  updates
   │  ├─ net/  netClient.ts (online switch, queue per host, timeouts, cache, file downloads)  lrclib.ts  coverArt.ts
   │  │        lastfm.ts  internetArchive.ts  ccmixter.ts
   │  └─ workers/  scanner.worker.ts  analytics.worker.ts (stats, Wrapped, recommender, playlist matching)  tags.worker.ts
   ├─ preload/  index.ts (window.resonance)  analysis.ts (analysis window only)
   └─ renderer/
      ├─ index.html  analysis.html  analysis/main.ts (hidden analysis window)
      └─ src/
         ├─ main.tsx  App.tsx (routes, shortcuts, mini mode)  styles.css
         ├─ audio/  engine.ts  mediaSession.ts  playTracker.ts  usePosition.ts
         ├─ stores/  player  playerPersist  library  playlists  settings  feedback  recs  lyrics  toast  ui  tagEditor
         │           freeDownloads  listenOnline  getSong  updates
         ├─ pages/   Home  Search  Library  Album  Artist  Genre  Playlist  Liked  Mix  Stats  Settings  Onboarding
         ├─ components/  layout/ (Sidebar, TopBar, PlayerBar, RightPanel)  tracks/  cards/  menus/  playlists/
         │               mini/  nowplaying/  lyrics/  queue/  stats/  wrapped/  mixes/  settings/  tags/  listen/  common/
         └─ lib/  dynamicColor  format  shortcuts  theme  stats  genreColor  util
tests: colocated *.test.ts (Vitest); *.bench.test.ts run only with BENCH=1
```

---

## 10. Testing and quality

- **Vitest** (Node environment) for everything in `shared/core`:
  - shuffle: permutation and no repeats over 10k runs; adjacency rate vs. Fisher–Yates over 1,000 runs
    on skewed libraries; on/off round trip; current track kept);
  - queue: two-layer ordering, prev 3 s rule, repeat modes, history, smart inserts, autoplay hand-off;
  - the play classifier;
  - affinity (decay half-life, skip penalties);
  - similarity (component renormalisation, symmetry, NPMI bounds);
  - the LRC parser;
  - the filename parser;
  - the artist splitter;
  - playlist import: parsers (Spotify export JSON, CSV header detection, M3U, text) and the matcher
    (junk stripping, version words, ISRC, duration tolerance, thresholds, "another song by the same
    artist") on a fixture of tricky pairs; `BENCH=1` times a large import (M7);
  - EQ presets, pre-amp headroom and loudness normalisation (`audioDsp.test.ts`, M7).
  - fuzzy matching (OSA distance, score order, typo limits), colour contrast (WCAG ratios, lightness search,
    AA in both themes), visualizer bands (log spacing, smoothing) — added in M3.
  - listen clock (seeks, sleep, throttled timers), history logging (sessions, clamping, classification,
    paused) and stats (ranges, local-time buckets, artist credit, streaks, forgotten favourites, Wrapped)
    against the real migrations — added in M4; `BENCH=1` also times stats on 100k events.
  - lyrics (M5): NetClient (pacing, timeouts, Retry-After, cache, offline) and the LRCLIB client
    (`main/net/*.test.ts`); the lyrics service against real ID3 files built by the test (source order,
    caching per file version, retries, offline, offsets, `.lrc` saving, dedupe); lyrics search.
  - playlists (M7, against the real migrations): entries, placeholders and their filling, reorder, smart
    rules (text, numbers, dates, likes, any/all, order and limit, sanitising rules from outside), M3U8 export; the Last.fm and MusicBrainz / Cover Art Archive
    clients (key checks, parsing, strict album match), online enrichment (covers applied once, Last.fm
    links and tags, a rejected key, offline) and Clear cache (what goes, what stays).
  - Edit tags (D184): `main/tags/tagFile.test.ts` makes one file per format with ffmpeg in its own temp
    folder and edits copies only (every field read back by node-taglib-sharp, music-metadata and the
    scanner; decoded audio MD5 unchanged; cover and ReplayGain kept; no temp file left; stale, read-only,
    open, damaged and unsupported files); `main/services/tagEditor.test.ts` (ids to files, order, one write
    at a time, rescans, leftovers) and `shared/tags.test.ts` (diffs, numbers, several values, temp names).
  - Free downloads (D195): licences, lengths and safe file names (`shared/freeDownloads.test.ts`); the
    Internet Archive and ccMixter clients (queries, what is kept and dropped, file choice, a source that is
    down); `NetClient.download` (streaming, progress, limits, redirects, never overwriting, cancel, idle
    timeout, Retry-After); the service from search to filled placeholder with a hand-built MP3 (matching,
    keys only, verification, file names, disk space, cancel), all against in-process fakes.
  - Listen online and folder playlists (D203, D207, D212, D227): the page and link rules for the services,
    their search addresses, YouTube Music's search page and a song from a video's title and channel
    (`shared/listenOnline.test.ts`);
    folder playlists in `main/services/playlists.test.ts` (order, one per folder, later songs once, removed
    ones stay out, missing files, stop following, deleting).
  - Get this song (D222): `addMissing` in `main/services/playlists.test.ts` (at the end, once, a song the
    playlist plays, the same title by someone else, filled in from the library, smart and unknown playlists).
  - Updates (D218): versions, the schedule and error kinds (`shared/updates.test.ts`); the update service with
    a stand-in updater (`main/services/updates.test.ts`: switches, timeouts, stalled and damaged downloads,
    install on close and Restart now, nothing during shutdown, late answers dropped, the notice after an
    update).
- Repository tests run against an in-memory SQLite DB (better-sqlite3 built for Node, alongside the
  Electron build); the search service and index writer are tested this way with the real migrations
  (`main/services/search.test.ts`); `BENCH=1` runs the 20k-track search benchmark.
- A synthetic library generator (20k fake tracks) drives perf checks for list scrolling, search latency
  and scan diffing.
- `scripts/smoke.mjs` drives the built app end to end (onboarding, library, playback, Now Playing, history,
  lyrics, recommendations, playlists and import, settings, online covers and Last.fm, storage, mini player,
  Edit tags on a copy of a fixture song, free downloads, restart: 184 checks). It serves mock LRCLIB,
  MusicBrainz, Cover Art Archive, Last.fm, Internet Archive and ccMixter servers on localhost; their
  `RESONANCE_*_URL` overrides (and `RESONANCE_DOWNLOADS_DIR`) are honoured only with `RESONANCE_TEST_HOOKS`,
  so no test reaches a real service. The update feed is a mock too (`RESONANCE_UPDATE_URL`): this version, a
  damaged one and a good one, and the installer run is only written down (D218). `SMOKE_EXE=<Resonance.exe>` runs the same checks against a packaged build.
  `scripts/scale.mjs` checks 20k tracks (scan, scroll, search, recommendations, playlists, import), and
  `scripts/screenshots.mjs` retakes the README screenshots.
- ESLint + Prettier, and `tsc --noEmit` per process project.

---

## 11. Packaging

- electron-builder (`electron-builder.yml`), **NSIS** target, x64: `npm run dist` → `release/<version>/
  Resonance-Setup-<version>.exe`. Per-user install (no admin) with optional directory choice, desktop and
  Start-menu shortcuts (D140).
- Icons: `build/icon.ico` (16–256 px) and `build/icon.png` (512 px), rendered from the logo SVG by
  `scripts/make-icon.mjs`.
- Only `out/**` and the production dependencies ship. better-sqlite3 13 and sharp load **N-API prebuilds**
  that work in Node and Electron alike, so packaging rebuilds nothing (`npmRebuild: false`); other
  platforms' binaries and sharp's wasm fallback are left out; `asarUnpack` keeps the native modules on disk,
  and node-taglib-sharp too, so the LGPL library stays a separate folder anyone can replace (D175).
  Chromium locales are trimmed to en-US and ro (D141).
- NSIS cannot open paths longer than 260 characters: release builds run in a clean clone at a short path,
  which also ties every installer to a commit (D142). `SMOKE_EXE=<…>/win-unpacked/Resonance.exe npm run
  smoke` runs the whole smoke test against the packaged app.
- Unsigned (no certificate): SmartScreen asks once ("More info → Run anyway").
- Updates (D213): `publish` (GitHub, adi839/resonance) makes electron-builder write `resources/app-update.yml`
  into the app and `latest.yml` beside the installer; `npm run dist` passes `--publish never`. Each GitHub
  release attaches `Resonance-Setup-<version>.exe`, its `.blockmap` (for smaller downloads later) and
  `latest.yml`; without `latest.yml` installed copies can't see the release.
- User data in `%APPDATA%/Resonance`: `resonance.db`, `covers/`, `logs/`; kept on uninstall.

---

## 12. Milestone mapping

| M | Delivers (modules) |
|---|---|
| M1 | scaffold, DB + migrations, scanner worker, watcher, covers/palette, protocol, library pages, basic engine |
| M2 | player bar, queue + shuffle core (+tests), repeat, right-panel queue, media keys/SMTC, thumbar, tray, state persistence |
| M3 | dynamic colour, Now Playing full-screen, visualizer, animations, skeletons, search (FTS5 + trigram + fuzzy), shortcuts sheet |
| M4 ✓ | play classifier (+tests), history/sessions, stats page, Wrapped + export; analytics worker; search popularity boost |
| M5 ✓ | LRC parser (+tests), NetClient + LRCLIB client, lyrics service (sidecar/embedded/LRCLIB, cache, retries), scan-time local lyrics, lyrics view (panel + Now Playing), offset adjuster, lyrics search (`lyrics_fts`), Online settings |
| M6 ✓ | analysis window + extractor, recommender worker (+tests), Home mixes, radio/autoplay, smart shuffle, likes/hide |
| M7 ✓ | playlists + smart playlists + placeholders + M3U8 export (§5.9), **file-based playlist import** (Spotify data, CSV, M3U, text; song lists only, matched to local files; §5.8; account/API import postponed, D161), settings completed (playback, online, desktop, storage), EQ / crossfade / normalisation, mini player, MusicBrainz + Cover Art Archive covers and Last.fm similar artists (§5.10), storage and Clear cache (§5.11), README; NSIS packaging since 0.5.0 |
| After M7 ✓ | **Edit tags** (stretch goal D50): tags worker with node-taglib-sharp, safe write with verification, two-step dialog with confirmation, forced rescan and playback reload (D175–D184) |
| After 1.1.0 ✓ | **Free downloads** (1.2.0) for missing playlist songs: Internet Archive (Netlabels, Live Music Archive) and ccMixter clients, licence rules, streamed downloads with verification, confirmation dialog, download folder as a music folder (§5.12, D186–D195) |
| After 1.2.0 ✓ | **Listen online** (1.3.0): YouTube Music's own pages in a locked-down panel with Resonance's search box, one player at a time, media keys, just the music (D196–D200); **playlists from folders** that follow them (§5.9, D201–D202) |
| After 1.3.0 ✓ | **YouTube Music / Spotify switch** (1.4.0): the panel searches either service; Spotify's pages for searching and browsing, its songs in the browser (D204–D207) |
| After 1.4.0 ✓ | **Just the songs** (1.5.0): the panel shows only the songs, their player and its ads, through YouTube Music's own Songs filter and Spotify's Songs page; the panel's buttons work while a song plays, and YouTube Music's home scrolls again (D208–D212) |
| After 1.6.0 ✓ | **Get this song** (1.7.0): a button in the Listen online panel keeps the song playing there in a playlist as a song you don't have, then offers a free download or five stores; never a download from the service (D219–D222) |
| After 1.7.0 ✓ | **YouTube in Listen online** (1.8.0): YouTube itself beside YouTube Music and Spotify, just the videos and their ads, full screen, muted previews that don't stop Resonance, Get this song from a video's title; never a download (D223–D227) |
| After 1.9.2 ✓ | **Headphone buttons** (1.10.0, D232): Windows' media controls already route them to `mediaSession`; presses are noted for Settings, and the optional one-button counter (`shared/core/pressCounter.ts`) turns two play/pause presses into next and three into previous. |
| After 1.8.0 ✓ | **Several output devices** (1.9.0): Settings → Playback → Output devices; tick several and the sound plays on all of them at once, each with a delay to line up Bluetooth with a cable; unplugged devices drop out and come back (D228–D231) |
| After 1.5.0 ✓ | **Updates from GitHub** (1.6.0): electron-updater with the app's GitHub releases, checks every 4 hours under the online switch, background download checked against its SHA-512, silent install when the app closes or with Restart now, Settings → Updates and the sidebar's Update ready (D213–D218) |
