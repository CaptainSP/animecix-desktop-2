// Offline watch → history/MAL sync (UX-ROADMAP step 13).

export interface SyncAccount {
  /** animecix user id as the site knows it. */
  userId: string;
  /** Mirrors User.record_history — the site never reports history when false. */
  recordHistory: boolean;
}

export interface WatchProgress {
  episodeId: string;
  position: number;
  duration: number;
  watched: boolean;
  /** Unix seconds. */
  updatedAt: number;
}

/**
 * progress   → POST /secure/history/report-current-time (idempotent, latest wins)
 * put_title  → POST /secure/history/put-title, which also queues the MAL
 *              update server side with attempts:1. Sent at most once per
 *              (episode, user) — the row is never re-created.
 */
export type SyncKind = 'progress' | 'put_title';
export type SyncStatus = 'pending' | 'sending' | 'done' | 'failed';

export interface SyncItem {
  id: number;
  kind: SyncKind;
  episodeId: string;
  userId: string;
  payload: string;
  status: SyncStatus;
  attempts: number;
  nextAttemptAt: number;
}

export interface OfflineSyncStore {
  getSyncAccount(): SyncAccount | null;
  setSyncAccount(account: SyncAccount | null): void;
  getWatchProgress(episodeId: string): WatchProgress | null;
  upsertWatchProgress(progress: WatchProgress): void;
  /** Replaces the pending progress row for (episode, user) and re-arms it. */
  upsertProgressSync(episodeId: string, userId: string, payload: string, now: number): void;
  /** INSERT OR IGNORE; false when a row (in any status) already existed. */
  insertPutTitleSync(episodeId: string, userId: string, payload: string, now: number): boolean;
  getDueSyncItems(userId: string, now: number): SyncItem[];
  updateSyncItem(id: number, patch: Partial<Pick<SyncItem, 'status' | 'attempts' | 'nextAttemptAt'>> & { lastError?: string }): void;
  /** Crash recovery: put_title rows left 'sending'. */
  resolveInterruptedSends(): void;
  getEpisodeInfo(episodeId: string): { animeTitle: string; posterUrl: string } | null;
}
