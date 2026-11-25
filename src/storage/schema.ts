// SQLite schema definitions for animecix-v2
// All tables use CREATE TABLE IF NOT EXISTS for idempotent initialization

export const INIT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS window_bounds (
    id     INTEGER PRIMARY KEY CHECK (id = 1),
    x      INTEGER,
    y      INTEGER,
    width  INTEGER NOT NULL DEFAULT 1280,
    height INTEGER NOT NULL DEFAULT 800,
    maximized INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO window_bounds (id) VALUES (1);
  CREATE TABLE IF NOT EXISTS subtitle_prefs (
    anime_id   TEXT PRIMARY KEY NOT NULL,
    language   TEXT NOT NULL DEFAULT 'tr',
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS download_queue (
    id          TEXT PRIMARY KEY NOT NULL,
    episode_id  TEXT NOT NULL,
    title       TEXT NOT NULL,
    url         TEXT NOT NULL,
    sub_urls    TEXT NOT NULL DEFAULT '[]',
    output_path TEXT NOT NULL,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'queued',
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS download_chunks (
    download_id      TEXT NOT NULL REFERENCES download_queue(id) ON DELETE CASCADE,
    chunk_index      INTEGER NOT NULL,
    byte_start       INTEGER NOT NULL,
    byte_end         INTEGER NOT NULL,
    bytes_downloaded INTEGER NOT NULL DEFAULT 0,
    temp_path        TEXT NOT NULL,
    completed        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (download_id, chunk_index)
  );
  CREATE TABLE IF NOT EXISTS cache_index (
    episode_id    TEXT PRIMARY KEY NOT NULL,
    mp4_path      TEXT NOT NULL,
    sub_paths     TEXT NOT NULL DEFAULT '[]',
    size_bytes    INTEGER NOT NULL DEFAULT 0,
    last_accessed INTEGER NOT NULL DEFAULT (unixepoch()),
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS episode_metadata (
    episode_id     TEXT PRIMARY KEY NOT NULL,
    anime_title    TEXT NOT NULL,
    season_number  TEXT NOT NULL DEFAULT '',
    episode_number TEXT NOT NULL DEFAULT '',
    translator     TEXT NOT NULL DEFAULT '',
    poster_url     TEXT NOT NULL DEFAULT '',
    poster_path    TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT 'download',
    size_bytes     INTEGER NOT NULL DEFAULT 0,
    video_path     TEXT NOT NULL DEFAULT '',
    sub_paths      TEXT NOT NULL DEFAULT '[]',
    created_at     INTEGER NOT NULL DEFAULT (unixepoch())
  );
  -- Migration: add size_bytes if missing (existing installs)
  INSERT OR IGNORE INTO settings (key, value) VALUES ('_migration_ep_meta_size', '0');
  -- Migration: add video_path + sub_paths for library decoupling from download_queue
  INSERT OR IGNORE INTO settings (key, value) VALUES ('_migration_ep_meta_video_path', '0');

  CREATE INDEX IF NOT EXISTS idx_episode_metadata_anime ON episode_metadata (anime_title);

  -- UX-ROADMAP step 13: per-title "Yeni bölümleri otomatik indir".
  -- quality: 'best' or a max height such as '720' (picked from what exists).
  CREATE TABLE IF NOT EXISTS auto_download_prefs (
    title_id   TEXT PRIMARY KEY NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 0,
    translator TEXT NOT NULL DEFAULT '',
    quality    TEXT NOT NULL DEFAULT 'best',
    title_name TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  -- One row per episode a push asked us to fetch; retried with backoff while
  -- the translator's video is not approved yet.
  CREATE TABLE IF NOT EXISTS auto_download_jobs (
    episode_id      TEXT PRIMARY KEY NOT NULL,
    title_id        TEXT NOT NULL,
    season          REAL NOT NULL,
    episode         REAL NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT NOT NULL DEFAULT '',
    created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
  );
  -- Episodes the auto-downloader fetched; only these are ever deleted by the
  -- disk limit / "izlenenleri sil" policy, never a manual download.
  CREATE TABLE IF NOT EXISTS auto_downloaded (
    episode_id TEXT PRIMARY KEY NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  -- Offline playback position per episode (library watched / in-progress).
  CREATE TABLE IF NOT EXISTS watch_progress (
    episode_id TEXT PRIMARY KEY NOT NULL,
    position   REAL NOT NULL DEFAULT 0,
    duration   REAL NOT NULL DEFAULT 0,
    watched    INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  -- Offline watches waiting to reach animecix-js. UNIQUE(kind, episode_id,
  -- user_id) is the "MAL tek deneme" guard: a put_title row is inserted with
  -- INSERT OR IGNORE and never re-created, so one episode reaches MAL once.
  CREATE TABLE IF NOT EXISTS sync_queue (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    kind            TEXT NOT NULL,
    episode_id      TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    payload         TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'pending',
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT NOT NULL DEFAULT '',
    created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at      INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (kind, episode_id, user_id)
  );
`;
