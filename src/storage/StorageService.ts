// Source: https://github.com/WiseLibs/better-sqlite3
// StorageService — synchronous SQLite wrapper for app settings and window bounds.
// Initialize once in main process before restoring window bounds.

import Database from 'better-sqlite3';
import { app } from 'electron';
import path from 'node:path';
import { INIT_SCHEMA } from './schema';
import type { DownloadQueueItem, DownloadStatus } from '../download/download.types';
import type {
  AutoDownloadJob,
  AutoDownloadPref,
  AutoDownloadSettings,
  AutoDownloadStore,
  DiskEpisode,
} from '../autodownload/autodownload.types';
import { DEFAULT_MAX_BYTES } from '../autodownload/policy';
import { normaliseQualityPref } from '../autodownload/quality';
import type { OfflineSyncStore, SyncAccount, SyncItem, WatchProgress } from '../offline-sync/offline-sync.types';
import type { LibraryRow } from '../library/library-groups';

export class StorageService implements AutoDownloadStore, OfflineSyncStore {
  private db: Database.Database;

  constructor() {
    const dbPath = path.join(app.getPath('userData'), 'animecix.db');
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(INIT_SCHEMA);
    this.runMigrations();
  }

  private runMigrations(): void {
    // Add size_bytes column to episode_metadata for existing installs
    const migrated = this.db
      .prepare("SELECT value FROM settings WHERE key = '_migration_ep_meta_size'")
      .get() as { value: string } | undefined;
    if (migrated && migrated.value === '0') {
      try {
        this.db.exec("ALTER TABLE episode_metadata ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0");
      } catch {
        // Column already exists — ignore
      }
      this.db.prepare("UPDATE settings SET value = '1' WHERE key = '_migration_ep_meta_size'").run();
    }

    // Add video_path + sub_paths columns to episode_metadata (library decoupling)
    const videoPathMigrated = this.db
      .prepare("SELECT value FROM settings WHERE key = '_migration_ep_meta_video_path'")
      .get() as { value: string } | undefined;
    if (videoPathMigrated && videoPathMigrated.value === '0') {
      try {
        this.db.exec("ALTER TABLE episode_metadata ADD COLUMN video_path TEXT NOT NULL DEFAULT ''");
      } catch { /* Column already exists */ }
      try {
        this.db.exec("ALTER TABLE episode_metadata ADD COLUMN sub_paths TEXT NOT NULL DEFAULT '[]'");
      } catch { /* Column already exists */ }
      // Backfill from existing completed downloads
      this.db.exec(`
        UPDATE episode_metadata SET
          video_path = COALESCE((SELECT output_path FROM download_queue WHERE download_queue.id = episode_metadata.episode_id AND download_queue.status = 'completed'), ''),
          sub_paths = COALESCE((SELECT sub_urls FROM download_queue WHERE download_queue.id = episode_metadata.episode_id AND download_queue.status = 'completed'), '[]')
        WHERE video_path = '' AND EXISTS (
          SELECT 1 FROM download_queue WHERE download_queue.id = episode_metadata.episode_id AND download_queue.status = 'completed'
        )
      `);
      this.db.prepare("UPDATE settings SET value = '1' WHERE key = '_migration_ep_meta_video_path'").run();
    }
  }

  getSetting(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(key, value);
  }

  getWindowBounds(): {
    x?: number;
    y?: number;
    width: number;
    height: number;
    maximized: boolean;
  } {
    const row = this.db
      .prepare('SELECT * FROM window_bounds WHERE id = 1')
      .get() as {
      x: number | null;
      y: number | null;
      width: number;
      height: number;
      maximized: number;
    };
    return {
      x: row.x ?? undefined,
      y: row.y ?? undefined,
      width: row.width,
      height: row.height,
      maximized: !!row.maximized,
    };
  }

  saveWindowBounds(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized: boolean;
  }): void {
    this.db
      .prepare(
        'UPDATE window_bounds SET x=?, y=?, width=?, height=?, maximized=? WHERE id=1',
      )
      .run(bounds.x, bounds.y, bounds.width, bounds.height, bounds.maximized ? 1 : 0);
  }

  getSubtitlePref(animeId: string): string {
    const row = this.db
      .prepare('SELECT language FROM subtitle_prefs WHERE anime_id = ?')
      .get(animeId) as { language: string } | undefined;
    return row?.language ?? 'tr';
  }

  setSubtitlePref(animeId: string, language: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO subtitle_prefs (anime_id, language, updated_at) VALUES (?, ?, unixepoch())')
      .run(animeId, language);
  }

  // ── Download queue methods ──────────────────────────────────────────────────

  enqueueDownload(item: {
    id: string;
    episodeId: string;
    title: string;
    url: string;
    subUrls: string;
    outputPath: string;
    totalBytes: number;
    chunks: { chunkIndex: number; byteStart: number; byteEnd: number; tempPath: string }[];
  }): void {
    const insertDownload = this.db.prepare(
      `INSERT INTO download_queue (id, episode_id, title, url, sub_urls, output_path, total_bytes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', unixepoch(), unixepoch())`,
    );
    const insertChunk = this.db.prepare(
      `INSERT INTO download_chunks (download_id, chunk_index, byte_start, byte_end, bytes_downloaded, temp_path, completed)
       VALUES (?, ?, ?, ?, 0, ?, 0)`,
    );
    const txn = this.db.transaction(() => {
      insertDownload.run(
        item.id,
        item.episodeId,
        item.title,
        item.url,
        item.subUrls,
        item.outputPath,
        item.totalBytes,
      );
      for (const chunk of item.chunks) {
        insertChunk.run(item.id, chunk.chunkIndex, chunk.byteStart, chunk.byteEnd, chunk.tempPath);
      }
    });
    txn();
  }

  updateChunkProgress(
    downloadId: string,
    chunkIndex: number,
    bytesDownloaded: number,
    completed = false,
  ): void {
    this.db
      .prepare(
        `UPDATE download_chunks SET bytes_downloaded = ?, completed = ? WHERE download_id = ? AND chunk_index = ?`,
      )
      .run(bytesDownloaded, completed ? 1 : 0, downloadId, chunkIndex);
  }

  updateDownloadStatus(id: string, status: string): void {
    this.db
      .prepare(`UPDATE download_queue SET status = ?, updated_at = unixepoch() WHERE id = ?`)
      .run(status, id);
  }

  getDownloadById(id: string): DownloadQueueItem | null {
    const row = this.db.prepare(`SELECT * FROM download_queue WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const chunks = this.db
      .prepare(`SELECT * FROM download_chunks WHERE download_id = ? ORDER BY chunk_index`)
      .all(id) as Record<string, unknown>[];
    return this._mapDownloadRow(row, chunks);
  }

  getIncompleteDownloads(): DownloadQueueItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM download_queue WHERE status IN ('queued','downloading','paused') ORDER BY created_at ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      const chunks = this.db
        .prepare(`SELECT * FROM download_chunks WHERE download_id = ? ORDER BY chunk_index`)
        .all(row['id'] as string) as Record<string, unknown>[];
      return this._mapDownloadRow(row, chunks);
    });
  }

  getAllDownloads(): DownloadQueueItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM download_queue ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      const chunks = this.db
        .prepare(`SELECT * FROM download_chunks WHERE download_id = ? ORDER BY chunk_index`)
        .all(row['id'] as string) as Record<string, unknown>[];
      return this._mapDownloadRow(row, chunks);
    });
  }

  deleteDownload(id: string): void {
    this.db.prepare(`DELETE FROM download_queue WHERE id = ?`).run(id);
  }

  private _mapDownloadRow(
    row: Record<string, unknown>,
    chunks: Record<string, unknown>[],
  ): DownloadQueueItem {
    return {
      id: row['id'] as string,
      episodeId: row['episode_id'] as string,
      title: row['title'] as string,
      url: row['url'] as string,
      subUrls: JSON.parse(row['sub_urls'] as string) as { language: string; url: string }[],
      outputPath: row['output_path'] as string,
      totalBytes: row['total_bytes'] as number,
      status: row['status'] as DownloadStatus,
      createdAt: row['created_at'] as number,
      updatedAt: row['updated_at'] as number,
      chunks: chunks.map((c) => ({
        downloadId: c['download_id'] as string,
        chunkIndex: c['chunk_index'] as number,
        byteStart: c['byte_start'] as number,
        byteEnd: c['byte_end'] as number,
        bytesDownloaded: c['bytes_downloaded'] as number,
        tempPath: c['temp_path'] as string,
        completed: !!(c['completed'] as number),
      })),
    };
  }

  // ── Cache index methods ─────────────────────────────────────────────────────

  addCacheEntry(entry: {
    episodeId: string;
    mp4Path: string;
    subPaths: string;
    sizeBytes: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO cache_index (episode_id, mp4_path, sub_paths, size_bytes, last_accessed, created_at)
         VALUES (?, ?, ?, ?, unixepoch(), unixepoch())`,
      )
      .run(entry.episodeId, entry.mp4Path, entry.subPaths, entry.sizeBytes);
  }

  getCacheEntry(episodeId: string): {
    episodeId: string;
    mp4Path: string;
    subPaths: string;
    sizeBytes: number;
    lastAccessed: number;
    createdAt: number;
  } | null {
    const row = this.db
      .prepare(`SELECT * FROM cache_index WHERE episode_id = ?`)
      .get(episodeId) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db
      .prepare(`UPDATE cache_index SET last_accessed = unixepoch() WHERE episode_id = ?`)
      .run(episodeId);
    return {
      episodeId: row['episode_id'] as string,
      mp4Path: row['mp4_path'] as string,
      subPaths: row['sub_paths'] as string,
      sizeBytes: row['size_bytes'] as number,
      lastAccessed: row['last_accessed'] as number,
      createdAt: row['created_at'] as number,
    };
  }

  deleteCacheEntry(episodeId: string): void {
    this.db.prepare(`DELETE FROM cache_index WHERE episode_id = ?`).run(episodeId);
  }

  deleteEpisodeMetadata(episodeId: string): void {
    this.db.prepare(`DELETE FROM episode_metadata WHERE episode_id = ?`).run(episodeId);
    // A later manual download of the same episode must not inherit the
    // "auto" mark (the disk policy only ever deletes auto downloads).
    this.db.prepare(`DELETE FROM auto_downloaded WHERE episode_id = ?`).run(episodeId);
  }

  updateEpisodeMetadataSize(episodeId: string, sizeBytes: number): void {
    this.db.prepare(`UPDATE episode_metadata SET size_bytes = ? WHERE episode_id = ?`).run(sizeBytes, episodeId);
  }

  updateEpisodeMetadataVideoPath(episodeId: string, videoPath: string, subPaths: string): void {
    this.db
      .prepare(`UPDATE episode_metadata SET video_path = ?, sub_paths = ? WHERE episode_id = ?`)
      .run(videoPath, subPaths, episodeId);
  }

  getEpisodeVideoPaths(episodeId: string): { videoPath: string; subPaths: string } | null {
    const row = this.db
      .prepare('SELECT video_path, sub_paths FROM episode_metadata WHERE episode_id = ?')
      .get(episodeId) as { video_path: string; sub_paths: string } | undefined;
    if (!row || !row.video_path) return null;
    return { videoPath: row.video_path, subPaths: row.sub_paths };
  }

  getCacheStats(): { totalBytes: number; episodes: { episodeId: string; sizeBytes: number }[] } {
    const totalRow = this.db
      .prepare(`SELECT COALESCE(SUM(size_bytes), 0) as total FROM cache_index`)
      .get() as { total: number };
    const episodes = this.db
      .prepare(`SELECT episode_id, size_bytes FROM cache_index ORDER BY episode_id`)
      .all() as { episode_id: string; size_bytes: number }[];
    return {
      totalBytes: totalRow.total,
      episodes: episodes.map((e) => ({ episodeId: e.episode_id, sizeBytes: e.size_bytes })),
    };
  }

  evictOldestCache(maxBytes: number): { episodeId: string; mp4Path: string; subPaths: string }[] {
    const evicted: { episodeId: string; mp4Path: string; subPaths: string }[] = [];
    const totalRow = this.db
      .prepare(`SELECT COALESCE(SUM(size_bytes), 0) as total FROM cache_index`)
      .get() as { total: number };
    let total = totalRow.total;
    while (total > maxBytes) {
      const oldest = this.db
        .prepare(`SELECT * FROM cache_index ORDER BY last_accessed ASC LIMIT 1`)
        .get() as Record<string, unknown> | undefined;
      if (!oldest) break;
      evicted.push({
        episodeId: oldest['episode_id'] as string,
        mp4Path: oldest['mp4_path'] as string,
        subPaths: oldest['sub_paths'] as string,
      });
      this.db
        .prepare(`DELETE FROM cache_index WHERE episode_id = ?`)
        .run(oldest['episode_id'] as string);
      total -= oldest['size_bytes'] as number;
    }
    return evicted;
  }

  // ── Episode metadata methods (Phase 7 — Library) ────────────────────────────

  upsertEpisodeMetadata(meta: {
    episodeId: string;
    animeTitle: string;
    seasonNumber: string;
    episodeNumber: string;
    translator: string;
    posterUrl: string;
    posterPath: string;
    source: 'download' | 'cache';
    sizeBytes?: number;
    videoPath?: string;
    subPaths?: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO episode_metadata
         (episode_id, anime_title, season_number, episode_number, translator, poster_url, poster_path, source, size_bytes, video_path, sub_paths, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())`
      )
      .run(
        meta.episodeId, meta.animeTitle, meta.seasonNumber,
        meta.episodeNumber, meta.translator, meta.posterUrl,
        meta.posterPath, meta.source, meta.sizeBytes ?? 0,
        meta.videoPath ?? '', meta.subPaths ?? '[]'
      );
  }

  getAnimeTitleForEpisode(episodeId: string): string | null {
    const row = this.db
      .prepare('SELECT anime_title FROM episode_metadata WHERE episode_id = ?')
      .get(episodeId) as { anime_title: string } | undefined;
    return row?.anime_title ?? null;
  }

  getAllEpisodeMetadata(): {
    episodeId: string;
    source: 'download' | 'cache';
    videoPath: string;
    subPaths: string;
    createdAt: number;
  }[] {
    const rows = this.db
      .prepare(`SELECT episode_id, source, video_path, sub_paths, created_at FROM episode_metadata`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      episodeId: r['episode_id'] as string,
      source: r['source'] as 'download' | 'cache',
      videoPath: (r['video_path'] as string) ?? '',
      subPaths: (r['sub_paths'] as string) ?? '[]',
      createdAt: (r['created_at'] as number) ?? 0,
    }));
  }

  getLibraryAnimes(): { animeTitle: string; posterPath: string; episodeCount: number }[] {
    const rows = this.db
      .prepare(
        `SELECT anime_title, MAX(poster_path) as poster_path, COUNT(*) as episode_count
         FROM episode_metadata
         GROUP BY anime_title
         ORDER BY anime_title ASC`
      )
      .all() as { anime_title: string; poster_path: string; episode_count: number }[];
    return rows.map((r) => ({
      animeTitle: r.anime_title,
      posterPath: r.poster_path,
      episodeCount: r.episode_count,
    }));
  }

  getLibraryEpisodes(animeTitle: string): {
    episodeId: string;
    animeTitle: string;
    seasonNumber: string;
    episodeNumber: string;
    translator: string;
    source: 'download' | 'cache';
    sizeBytes: number;
    createdAt: number;
    offlineUrl: string;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT episode_id, anime_title, season_number, episode_number,
                translator, source, size_bytes, created_at
         FROM episode_metadata
         WHERE anime_title = ?
         ORDER BY season_number ASC, CAST(episode_number AS INTEGER) ASC`
      )
      .all(animeTitle) as Record<string, unknown>[];
    return rows.map((r) => ({
      episodeId: r['episode_id'] as string,
      animeTitle: r['anime_title'] as string,
      seasonNumber: r['season_number'] as string,
      episodeNumber: r['episode_number'] as string,
      translator: r['translator'] as string,
      source: r['source'] as 'download' | 'cache',
      sizeBytes: r['size_bytes'] as number,
      createdAt: r['created_at'] as number,
      offlineUrl: `animecix-offline://episode/${r['episode_id']}/video`,
    }));
  }

  // ── Auto-download (UX-ROADMAP step 13) ─────────────────────────────────────

  getAutoDownloadPref(titleId: string): AutoDownloadPref | null {
    const row = this.db
      .prepare('SELECT * FROM auto_download_prefs WHERE title_id = ?')
      .get(titleId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      titleId: row['title_id'] as string,
      enabled: !!row['enabled'],
      translator: (row['translator'] as string) ?? '',
      quality: normaliseQualityPref(row['quality']),
      titleName: (row['title_name'] as string) ?? '',
    };
  }

  setAutoDownloadPref(pref: AutoDownloadPref): void {
    this.db
      .prepare(
        `INSERT INTO auto_download_prefs (title_id, enabled, translator, quality, title_name, updated_at)
         VALUES (?, ?, ?, ?, ?, unixepoch())
         ON CONFLICT(title_id) DO UPDATE SET enabled = excluded.enabled, translator = excluded.translator,
           quality = excluded.quality, title_name = excluded.title_name, updated_at = unixepoch()`,
      )
      .run(pref.titleId, pref.enabled ? 1 : 0, pref.translator, pref.quality, pref.titleName);
  }

  getAutoDownloadTitleIds(): string[] {
    const rows = this.db
      .prepare('SELECT title_id FROM auto_download_prefs WHERE enabled = 1')
      .all() as { title_id: string }[];
    return rows.map((r) => r.title_id);
  }

  getAutoDownloadSettings(): AutoDownloadSettings {
    const max = Number(this.getSetting('autodl_max_bytes'));
    return {
      maxBytes: Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_BYTES,
      deleteWatched: this.getSetting('autodl_delete_watched') === '1',
    };
  }

  setAutoDownloadSettings(settings: Partial<AutoDownloadSettings>): void {
    if (settings.maxBytes !== undefined) this.setSetting('autodl_max_bytes', String(Math.floor(settings.maxBytes)));
    if (settings.deleteWatched !== undefined) this.setSetting('autodl_delete_watched', settings.deleteWatched ? '1' : '0');
  }

  private mapJob(row: Record<string, unknown>): AutoDownloadJob {
    return {
      episodeId: row['episode_id'] as string,
      titleId: row['title_id'] as string,
      season: row['season'] as number,
      episode: row['episode'] as number,
      status: row['status'] as AutoDownloadJob['status'],
      attempts: row['attempts'] as number,
      nextAttemptAt: row['next_attempt_at'] as number,
      lastError: row['last_error'] as string,
      createdAt: row['created_at'] as number,
    };
  }

  getAutoDownloadJob(episodeId: string): AutoDownloadJob | null {
    const row = this.db.prepare('SELECT * FROM auto_download_jobs WHERE episode_id = ?').get(episodeId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapJob(row) : null;
  }

  insertAutoDownloadJob(job: { episodeId: string; titleId: string; season: number; episode: number; now: number }): boolean {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO auto_download_jobs (episode_id, title_id, season, episode, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
      )
      .run(job.episodeId, job.titleId, job.season, job.episode, job.now, job.now, job.now);
    return info.changes > 0;
  }

  updateAutoDownloadJob(
    episodeId: string,
    patch: Partial<Pick<AutoDownloadJob, 'status' | 'attempts' | 'nextAttemptAt' | 'lastError'>>,
  ): void {
    const cols: Record<string, unknown> = {
      status: patch.status,
      attempts: patch.attempts,
      next_attempt_at: patch.nextAttemptAt,
      last_error: patch.lastError,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (set.length === 0) return;
    this.db
      .prepare(`UPDATE auto_download_jobs SET ${set.map(([k]) => `${k} = ?`).join(', ')}, updated_at = unixepoch() WHERE episode_id = ?`)
      .run(...set.map(([, v]) => v), episodeId);
  }

  getDueAutoDownloadJobs(now: number): AutoDownloadJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM auto_download_jobs WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at ASC`)
      .all(now) as Record<string, unknown>[];
    return rows.map((r) => this.mapJob(r));
  }

  listAutoDownloadJobs(): AutoDownloadJob[] {
    const rows = this.db
      .prepare('SELECT * FROM auto_download_jobs ORDER BY created_at DESC LIMIT 200')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapJob(r));
  }

  markAutoDownloaded(episodeId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO auto_downloaded (episode_id) VALUES (?)').run(episodeId);
  }

  getLastTranslatorForTitle(titleId: string): string {
    const row = this.db
      .prepare(
        `SELECT translator FROM episode_metadata
         WHERE (episode_id = ? OR substr(episode_id, 1, ?) = ?) AND translator != ''
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(titleId, titleId.length + 1, `${titleId}_`) as { translator: string } | undefined;
    return row?.translator ?? '';
  }

  isEpisodeOffline(episodeId: string): boolean {
    if (this.getEpisodeVideoPaths(episodeId)) return true;
    const dl = this.db.prepare('SELECT status FROM download_queue WHERE id = ?').get(episodeId) as
      | { status: string }
      | undefined;
    return !!dl && dl.status !== 'failed';
  }

  getDownloadedEpisodes(): DiskEpisode[] {
    const rows = this.db
      .prepare(
        `SELECT m.episode_id, m.size_bytes, m.created_at,
                (a.episode_id IS NOT NULL) AS auto, COALESCE(w.watched, 0) AS watched, COALESCE(w.updated_at, 0) AS watched_at
         FROM episode_metadata m
         LEFT JOIN auto_downloaded a ON a.episode_id = m.episode_id
         LEFT JOIN watch_progress w ON w.episode_id = m.episode_id
         WHERE m.source = 'download'`,
      )
      .all() as Record<string, number | string>[];
    return rows.map((r) => ({
      episodeId: r['episode_id'] as string,
      sizeBytes: Number(r['size_bytes']) || 0,
      autoDownloaded: !!r['auto'],
      watched: !!r['watched'],
      watchedAt: Number(r['watched_at']) || 0,
      createdAt: Number(r['created_at']) || 0,
    }));
  }

  // ── Offline watch progress + sync queue (UX-ROADMAP step 13) ───────────────

  getSyncAccount(): SyncAccount | null {
    const raw = this.getSetting('sync_account');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as SyncAccount;
      return parsed && typeof parsed.userId === 'string' && parsed.userId ? parsed : null;
    } catch {
      return null;
    }
  }

  setSyncAccount(account: SyncAccount | null): void {
    this.setSetting('sync_account', account ? JSON.stringify(account) : '');
  }

  getWatchProgress(episodeId: string): WatchProgress | null {
    const row = this.db.prepare('SELECT * FROM watch_progress WHERE episode_id = ?').get(episodeId) as
      | Record<string, number | string>
      | undefined;
    if (!row) return null;
    return {
      episodeId,
      position: Number(row['position']),
      duration: Number(row['duration']),
      watched: !!row['watched'],
      updatedAt: Number(row['updated_at']),
    };
  }

  upsertWatchProgress(p: WatchProgress): void {
    this.db
      .prepare(
        `INSERT INTO watch_progress (episode_id, position, duration, watched, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(episode_id) DO UPDATE SET position = excluded.position, duration = excluded.duration,
           watched = excluded.watched, updated_at = excluded.updated_at`,
      )
      .run(p.episodeId, p.position, p.duration, p.watched ? 1 : 0, p.updatedAt);
  }

  upsertProgressSync(episodeId: string, userId: string, payload: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO sync_queue (kind, episode_id, user_id, payload, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES ('progress', ?, ?, ?, 'pending', 0, ?, ?, ?)
         ON CONFLICT(kind, episode_id, user_id) DO UPDATE SET payload = excluded.payload, status = 'pending',
           attempts = 0, next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at`,
      )
      .run(episodeId, userId, payload, now, now, now);
  }

  insertPutTitleSync(episodeId: string, userId: string, payload: string, now: number): boolean {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO sync_queue (kind, episode_id, user_id, payload, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES ('put_title', ?, ?, ?, 'pending', 0, ?, ?, ?)`,
      )
      .run(episodeId, userId, payload, now, now, now);
    return info.changes > 0;
  }

  getDueSyncItems(userId: string, now: number): SyncItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sync_queue WHERE user_id = ? AND status = 'pending' AND next_attempt_at <= ? ORDER BY id ASC LIMIT 100`,
      )
      .all(userId, now) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r['id'] as number,
      kind: r['kind'] as SyncItem['kind'],
      episodeId: r['episode_id'] as string,
      userId: r['user_id'] as string,
      payload: r['payload'] as string,
      status: r['status'] as SyncItem['status'],
      attempts: r['attempts'] as number,
      nextAttemptAt: r['next_attempt_at'] as number,
    }));
  }

  updateSyncItem(
    id: number,
    patch: Partial<Pick<SyncItem, 'status' | 'attempts' | 'nextAttemptAt'>> & { lastError?: string },
  ): void {
    const cols: Record<string, unknown> = {
      status: patch.status,
      attempts: patch.attempts,
      next_attempt_at: patch.nextAttemptAt,
      last_error: patch.lastError,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (set.length === 0) return;
    this.db
      .prepare(`UPDATE sync_queue SET ${set.map(([k]) => `${k} = ?`).join(', ')}, updated_at = unixepoch() WHERE id = ?`)
      .run(...set.map(([, v]) => v), id);
  }

  resolveInterruptedSends(): void {
    // A put_title cut off mid-request may already have reached the server (and
    // queued its single MAL attempt) — count it as sent rather than repeat it.
    this.db.exec(`
      UPDATE sync_queue SET status = 'done', last_error = 'interrupted' WHERE status = 'sending' AND kind = 'put_title';
      UPDATE sync_queue SET status = 'pending' WHERE status = 'sending' AND kind = 'progress';
    `);
  }

  getEpisodeInfo(episodeId: string): { animeTitle: string; posterUrl: string } | null {
    const row = this.db
      .prepare('SELECT anime_title, poster_url FROM episode_metadata WHERE episode_id = ?')
      .get(episodeId) as { anime_title: string; poster_url: string } | undefined;
    return row ? { animeTitle: row.anime_title, posterUrl: row.poster_url } : null;
  }

  /** Library rows joined with watch state, for buildLibraryGroups. */
  getLibraryRows(): LibraryRow[] {
    const rows = this.db
      .prepare(
        `SELECT m.episode_id, m.anime_title, m.season_number, m.episode_number, m.translator, m.source,
                m.size_bytes, m.created_at, m.poster_path,
                COALESCE(w.position, 0) AS position, COALESCE(w.duration, 0) AS duration,
                COALESCE(w.watched, 0) AS watched, COALESCE(w.updated_at, 0) AS watched_at,
                (a.episode_id IS NOT NULL) AS auto
         FROM episode_metadata m
         LEFT JOIN watch_progress w ON w.episode_id = m.episode_id
         LEFT JOIN auto_downloaded a ON a.episode_id = m.episode_id`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      episodeId: r['episode_id'] as string,
      animeTitle: r['anime_title'] as string,
      seasonNumber: r['season_number'] as string,
      episodeNumber: r['episode_number'] as string,
      translator: r['translator'] as string,
      source: r['source'] as 'download' | 'cache',
      sizeBytes: Number(r['size_bytes']) || 0,
      createdAt: Number(r['created_at']) || 0,
      posterPath: (r['poster_path'] as string) ?? '',
      position: Number(r['position']) || 0,
      duration: Number(r['duration']) || 0,
      watched: !!r['watched'],
      watchedAt: Number(r['watched_at']) || 0,
      autoDownloaded: !!r['auto'],
    }));
  }

  close(): void {
    this.db.close();
  }
}
