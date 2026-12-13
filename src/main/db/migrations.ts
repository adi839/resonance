/** Ordered schema migrations. Never edit a shipped migration; append a new one. */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'init',
    sql: /* sql */ `
-- ───────── Library ─────────
CREATE TABLE folders (
  id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
  added_at INTEGER NOT NULL, last_scan_at INTEGER
);

CREATE TABLE covers (
  id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('embedded','folder','caa','custom')),
  width INTEGER, height INTEGER, palette_json TEXT
);

CREATE TABLE artists (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort_name TEXT NOT NULL, name_norm TEXT NOT NULL UNIQUE,
  image_cover_id INTEGER REFERENCES covers(id)
);

CREATE TABLE albums (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_norm TEXT NOT NULL,
  album_artist_id INTEGER REFERENCES artists(id),
  group_key TEXT NOT NULL UNIQUE,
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
  artist_display TEXT NOT NULL,
  track_no INTEGER, track_total INTEGER, disc_no INTEGER, disc_total INTEGER, year INTEGER,
  duration_ms INTEGER NOT NULL, bitrate INTEGER, sample_rate INTEGER, codec TEXT, lossless INTEGER NOT NULL DEFAULT 0,
  playable INTEGER NOT NULL DEFAULT 1,
  rg_track_gain REAL, rg_track_peak REAL, rg_album_gain REAL, rg_album_peak REAL,
  cover_id INTEGER REFERENCES covers(id),
  meta_source TEXT NOT NULL DEFAULT 'tags' CHECK (meta_source IN ('tags','filename','mixed')),
  missing INTEGER NOT NULL DEFAULT 0, missing_since INTEGER,
  added_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX tracks_album ON tracks(album_id, disc_no, track_no);
CREATE INDEX tracks_added ON tracks(added_at);
CREATE INDEX tracks_folder ON tracks(folder_id);
CREATE INDEX tracks_move ON tracks(missing, size);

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
CREATE INDEX track_genres_genre ON track_genres(genre_id);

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
  end_reason TEXT NOT NULL,
  context_type TEXT, context_id TEXT,
  source TEXT NOT NULL
);
CREATE INDEX play_events_time ON play_events(started_at);
CREATE INDEX play_events_track ON play_events(track_id, started_at);
CREATE INDEX play_events_session ON play_events(session_id, started_at);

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
  rules_json TEXT, custom_cover_hash TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE playlist_tracks (
  id INTEGER PRIMARY KEY,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id),
  rank TEXT NOT NULL, added_at INTEGER NOT NULL
);
CREATE INDEX playlist_tracks_order ON playlist_tracks(playlist_id, rank);

-- ───────── Lyrics ─────────
CREATE TABLE lyrics (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  source TEXT NOT NULL, synced TEXT, plain TEXT, has_word_timing INTEGER NOT NULL DEFAULT 0,
  instrumental INTEGER NOT NULL DEFAULT 0, lrclib_id INTEGER,
  user_offset_ms INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL, retry_after INTEGER
);

-- ───────── Audio features & recommender caches ─────────
CREATE TABLE audio_features (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  extractor TEXT NOT NULL, version INTEGER NOT NULL,
  bpm REAL, bpm_confidence REAL, key TEXT, scale TEXT, key_strength REAL,
  loudness_lufs REAL, energy REAL, danceability REAL, dynamic_complexity REAL,
  spectral_centroid REAL, spectral_flatness REAL,
  mfcc_mean BLOB, chroma_mean BLOB, vector BLOB,
  analyzed_at INTEGER NOT NULL, error TEXT
);

CREATE TABLE track_neighbors (
  track_id INTEGER NOT NULL, neighbor_id INTEGER NOT NULL,
  score REAL NOT NULL, parts_json TEXT,
  PRIMARY KEY (track_id, neighbor_id)
) WITHOUT ROWID;

CREATE TABLE mixes (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, slot INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL, subtitle TEXT, explanation_json TEXT, seed_json TEXT,
  cold_start INTEGER NOT NULL DEFAULT 0, generated_at INTEGER NOT NULL, valid_until INTEGER NOT NULL
);
CREATE TABLE mix_tracks (
  mix_id INTEGER NOT NULL REFERENCES mixes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, track_id INTEGER NOT NULL, novel INTEGER NOT NULL DEFAULT 0,
  reason_track_id INTEGER,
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

-- ───────── App state ─────────
CREATE TABLE kv ( key TEXT PRIMARY KEY, value_json TEXT NOT NULL ) WITHOUT ROWID;

-- ───────── Search ─────────
CREATE VIRTUAL TABLE search_fts USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, primary_text, secondary_text, lyrics,
  tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
CREATE VIRTUAL TABLE search_tri USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, text, tokenize = 'trigram'
);
`
  },
  {
    version: 2,
    name: 'partial move index',
    // The (missing, size) index made the planner use it for every "missing = 0" lookup on a fresh DB
    // (no statistics yet), turning album finalisation into a full scan per album. A partial index is
    // only eligible for the move-detection query, which is the only one that needs it.
    sql: `
DROP INDEX IF EXISTS tracks_move;
CREATE INDEX tracks_move ON tracks(size, duration_ms) WHERE missing = 1;
`
  },
  {
    version: 3,
    name: 'play event local time',
    // The UTC offset (minutes) at the moment of the play, so stats can bucket by the listener's local
    // day / hour / weekday with plain arithmetic, and a trip abroad keeps the hours it was played at.
    sql: `
ALTER TABLE play_events ADD COLUMN tz_offset_min INTEGER NOT NULL DEFAULT 0;
CREATE INDEX play_events_counted ON play_events(counted, track_id, started_at);
`
  },
  {
    version: 4,
    name: 'lyrics search index',
    // FTS5 keeps one doclist per word across all columns, so lyrics in search_fts made every title/artist
    // query decode lyric positions too (2–10× slower for common words at 20k songs). Lyrics get their own
    // table (rowid = track id); search_fts.lyrics stays empty. Filled by the search index rebuild (version 2).
    sql: `
CREATE VIRTUAL TABLE lyrics_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
`
  },
  {
    version: 5,
    name: 'stale audio features',
    // A file replaced in place (new size or modification time) may be different audio: its analysis is
    // dropped so the background analysis does it again (D148). A move keeps both, and the analysis.
    sql: `
CREATE TRIGGER audio_features_stale AFTER UPDATE OF size, mtime_ms ON tracks
WHEN OLD.size IS NOT NEW.size OR OLD.mtime_ms IS NOT NEW.mtime_ms
BEGIN
  DELETE FROM audio_features WHERE track_id = NEW.id;
END;
`
  },
  {
    version: 6,
    name: 'playlists',
    // No release before M7 wrote playlists, so the entry table is replaced outright. An entry keeps what the
    // song was (title, artist, album, length, ISRC): an imported song you don't have yet stays in the
    // playlist as a placeholder and fills in when a matching file is scanned (D77); a song whose file goes
    // away keeps its place the same way. ISRCs from tags make imported lists match exactly (D78).
    sql: `
DROP TABLE IF EXISTS playlist_tracks;
CREATE TABLE playlist_entries (
  id INTEGER PRIMARY KEY,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,
  track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
  title TEXT NOT NULL, artist TEXT, album TEXT, duration_ms INTEGER, isrc TEXT,
  added_at INTEGER NOT NULL
);
CREATE INDEX playlist_entries_order ON playlist_entries(playlist_id, pos);
CREATE INDEX playlist_entries_track ON playlist_entries(track_id);
CREATE INDEX playlist_entries_missing ON playlist_entries(playlist_id) WHERE track_id IS NULL;
ALTER TABLE playlists ADD COLUMN source TEXT;
ALTER TABLE tracks ADD COLUMN isrc TEXT;
CREATE INDEX tracks_isrc ON tracks(isrc) WHERE isrc IS NOT NULL;
`
  },
  {
    version: 7,
    name: 'online lookups',
    // when each album / artist was last looked up online and what came of it, so a lookup that found nothing
    // is not repeated for a month (a failed one: a week). Cleared with the cache (Settings → Storage).
    sql: `
CREATE TABLE online_lookups (
  kind TEXT NOT NULL, entity_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('found','none','error')), looked_at INTEGER NOT NULL,
  PRIMARY KEY (kind, entity_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS albums_artist ON albums(album_artist_id);
`
  },
  {
    version: 8,
    name: 'playlists that follow a folder',
    // A playlist made from a folder (D201) remembers the folder, and every song it has taken from there: a
    // song that turns up in the folder later joins it once; one the user removes from it stays out.
    sql: `
ALTER TABLE playlists ADD COLUMN folder_path TEXT;
CREATE TABLE playlist_folder_seen (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
) WITHOUT ROWID;
`
  }
]
