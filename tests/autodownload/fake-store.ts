// In-memory AutoDownloadStore + OfflineSyncStore mirroring StorageService's
// SQL semantics (better-sqlite3 cannot load under vitest's Node ABI).

import type {
  AutoDownloadJob,
  AutoDownloadPref,
  AutoDownloadSettings,
  AutoDownloadStore,
  DiskEpisode,
} from '../../src/autodownload/autodownload.types';
import type { OfflineSyncStore, SyncAccount, SyncItem, WatchProgress } from '../../src/offline-sync/offline-sync.types';

export class FakeStore implements AutoDownloadStore, OfflineSyncStore {
  prefs = new Map<string, AutoDownloadPref>();
  settings: AutoDownloadSettings = { maxBytes: 100, deleteWatched: false };
  jobs = new Map<string, AutoDownloadJob>();
  auto = new Set<string>();
  offline = new Set<string>();
  translators = new Map<string, string>();
  disk: DiskEpisode[] = [];
  account: SyncAccount | null = null;
  progress = new Map<string, WatchProgress>();
  queue: (SyncItem & { lastError?: string })[] = [];
  info = new Map<string, { animeTitle: string; posterUrl: string }>();
  private nextId = 1;

  getAutoDownloadPref(titleId: string) { return this.prefs.get(titleId) ?? null; }
  setAutoDownloadPref(pref: AutoDownloadPref) { this.prefs.set(pref.titleId, pref); }
  getAutoDownloadSettings() { return this.settings; }
  setAutoDownloadSettings(s: Partial<AutoDownloadSettings>) { this.settings = { ...this.settings, ...s }; }
  getAutoDownloadJob(id: string) { return this.jobs.get(id) ?? null; }
  insertAutoDownloadJob(job: { episodeId: string; titleId: string; season: number; episode: number; now: number }) {
    if (this.jobs.has(job.episodeId)) return false;
    this.jobs.set(job.episodeId, {
      episodeId: job.episodeId, titleId: job.titleId, season: job.season, episode: job.episode,
      status: 'pending', attempts: 0, nextAttemptAt: job.now, lastError: '', createdAt: job.now,
    });
    return true;
  }
  updateAutoDownloadJob(id: string, patch: Partial<AutoDownloadJob>) {
    const job = this.jobs.get(id);
    if (job) this.jobs.set(id, { ...job, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
  }
  getDueAutoDownloadJobs(now: number) {
    return [...this.jobs.values()].filter((j) => j.status === 'pending' && j.nextAttemptAt <= now);
  }
  listAutoDownloadJobs() { return [...this.jobs.values()]; }
  markAutoDownloaded(id: string) { this.auto.add(id); }
  getLastTranslatorForTitle(titleId: string) { return this.translators.get(titleId) ?? ''; }
  isEpisodeOffline(id: string) { return this.offline.has(id); }
  getDownloadedEpisodes() { return this.disk; }

  getSyncAccount() { return this.account; }
  setSyncAccount(a: SyncAccount | null) { this.account = a; }
  getWatchProgress(id: string) { return this.progress.get(id) ?? null; }
  upsertWatchProgress(p: WatchProgress) { this.progress.set(p.episodeId, p); }
  upsertProgressSync(episodeId: string, userId: string, payload: string, now: number) {
    const row = this.queue.find((q) => q.kind === 'progress' && q.episodeId === episodeId && q.userId === userId);
    if (row) Object.assign(row, { payload, status: 'pending', attempts: 0, nextAttemptAt: now });
    else this.queue.push({ id: this.nextId++, kind: 'progress', episodeId, userId, payload, status: 'pending', attempts: 0, nextAttemptAt: now });
  }
  insertPutTitleSync(episodeId: string, userId: string, payload: string, now: number) {
    if (this.queue.some((q) => q.kind === 'put_title' && q.episodeId === episodeId && q.userId === userId)) return false;
    this.queue.push({ id: this.nextId++, kind: 'put_title', episodeId, userId, payload, status: 'pending', attempts: 0, nextAttemptAt: now });
    return true;
  }
  getDueSyncItems(userId: string, now: number) {
    return this.queue.filter((q) => q.userId === userId && q.status === 'pending' && q.nextAttemptAt <= now).map((q) => ({ ...q }));
  }
  updateSyncItem(id: number, patch: Partial<SyncItem> & { lastError?: string }) {
    const row = this.queue.find((q) => q.id === id);
    if (row) Object.assign(row, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  }
  resolveInterruptedSends() {
    for (const q of this.queue) {
      if (q.status === 'sending') q.status = q.kind === 'put_title' ? 'done' : 'pending';
    }
  }
  getEpisodeInfo(id: string) { return this.info.get(id) ?? null; }
}
