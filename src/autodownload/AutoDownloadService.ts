// AutoDownloadService — UX-ROADMAP step 13 "Masaüstü oto-indirme".
//
// Flow: FCM new-episode push (src/notifications) → handlePush parses the
// episode link → if the title has auto-download on, a job row is written →
// processDue resolves the episode through animecix-js (batch-download), picks
// a quality from what exists, and hands it to the existing DownloadQueue via
// the same path as `download:start`. Jobs that find no approved video yet, or
// only another translator's, are retried with backoff (policy.ts).
//
// Deliberately storage-agnostic (AutoDownloadStore) so it is unit tested
// without better-sqlite3, whose native ABI does not match vitest's Node.

import type {
  AutoDownloadJob,
  AutoDownloadStore,
  ResolvedEpisode,
  ResolveResult,
} from './autodownload.types';
import { episodeIdFor, parseEpisodeLink, type EpisodeRef } from './episode-link';
import { pickQuality } from './quality';
import {
  DISK_FULL_RETRY_SEC,
  MAX_ATTEMPTS,
  acceptTranslator,
  planDiskSpace,
  removableWatched,
  retryDelaySec,
} from './policy';

export interface AutoDownloadDeps {
  store: AutoDownloadStore;
  resolve: (titleId: string, season: number, episode: number, translator: string) => Promise<ResolveResult>;
  /** Same path as the `download:start` IPC (metadata + DownloadQueue.add). */
  enqueue: (video: ResolvedEpisode, url: string) => Promise<void>;
  /** Same path as `storage:deleteDownload` (files + rows). */
  deleteEpisode: (episodeId: string) => Promise<void>;
  notify?: (title: string, body: string) => void;
  /** Unix seconds. */
  now?: () => number;
}

export type AttemptOutcome = 'enqueued' | 'done' | 'cancelled' | 'retry' | 'gave_up';

export class AutoDownloadService {
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private now: () => number;

  constructor(private deps: AutoDownloadDeps) {
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.processDue(), intervalMs);
    void this.processDue();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Entry point for every push. Returns the job's episodeId when one was
   * created. Non-episode pushes and titles without the preference are ignored.
   */
  handlePush(url: string | null | undefined): string | null {
    const ref = parseEpisodeLink(url);
    if (!ref) return null;
    return this.request(ref);
  }

  request(ref: EpisodeRef): string | null {
    const pref = this.deps.store.getAutoDownloadPref(ref.titleId);
    if (!pref?.enabled) return null;
    const episodeId = episodeIdFor(ref);
    if (this.deps.store.isEpisodeOffline(episodeId)) return null;
    // FCM replays and duplicate pushes land on the existing row.
    const created = this.deps.store.insertAutoDownloadJob({ ...ref, episodeId, now: this.now() });
    if (created) void this.processDue();
    return created ? episodeId : null;
  }

  /** Runs every due job once; re-entrant calls are no-ops. */
  async processDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.cleanupWatched();
      for (const job of this.deps.store.getDueAutoDownloadJobs(this.now())) {
        try {
          await this.attempt(job);
        } catch (err) {
          // A single bad job must not stall the rest; it is retried later.
          console.error('[autodownload] job failed:', job.episodeId, err);
          this.retry(job, 'exception');
        }
      }
    } finally {
      this.running = false;
    }
  }

  async attempt(job: AutoDownloadJob): Promise<AttemptOutcome> {
    const { store } = this.deps;
    const pref = store.getAutoDownloadPref(job.titleId);
    if (!pref?.enabled) {
      store.updateAutoDownloadJob(job.episodeId, { status: 'cancelled' });
      return 'cancelled';
    }
    if (store.isEpisodeOffline(job.episodeId)) {
      store.updateAutoDownloadJob(job.episodeId, { status: 'done' });
      return 'done';
    }

    const translator = pref.translator || store.getLastTranslatorForTitle(job.titleId);
    const result = await this.deps.resolve(job.titleId, job.season, job.episode, translator);
    if (result.kind !== 'ok') {
      const reason = result.kind === 'missing' ? result.reason : result.kind === 'auth' ? 'auth' : result.message;
      return this.retry(job, reason);
    }

    const video = result.video;
    if (!acceptTranslator(translator, video.translator, this.now() - job.createdAt)) {
      return this.retry(job, 'translator_pending');
    }

    const option = pickQuality(video.urls, pref.quality);
    if (!option) return this.retry(job, 'no_quality');

    const settings = store.getAutoDownloadSettings();
    const plan = planDiskSpace(store.getDownloadedEpisodes(), option.size ?? 0, settings.maxBytes, settings.deleteWatched, this.now());
    for (const episodeId of plan.remove) await this.deps.deleteEpisode(episodeId);
    if (!plan.fits) {
      if (job.lastError !== 'disk_full') {
        this.deps.notify?.('Otomatik indirme bekliyor', 'İndirme klasörü için ayarladığın disk sınırı doldu.');
      }
      store.updateAutoDownloadJob(job.episodeId, {
        lastError: 'disk_full',
        nextAttemptAt: this.now() + DISK_FULL_RETRY_SEC,
      });
      return 'retry';
    }

    await this.deps.enqueue(video, option.url);
    store.markAutoDownloaded(job.episodeId);
    store.updateAutoDownloadJob(job.episodeId, { status: 'enqueued', lastError: '' });
    return 'enqueued';
  }

  /** "İzlenenleri sil": removes auto-downloaded, watched, idle episodes. */
  async cleanupWatched(): Promise<string[]> {
    const settings = this.deps.store.getAutoDownloadSettings();
    if (!settings.deleteWatched) return [];
    const removed: string[] = [];
    for (const ep of removableWatched(this.deps.store.getDownloadedEpisodes(), this.now())) {
      await this.deps.deleteEpisode(ep.episodeId);
      removed.push(ep.episodeId);
    }
    return removed;
  }

  private retry(job: AutoDownloadJob, reason: string): AttemptOutcome {
    const attempts = job.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      this.deps.store.updateAutoDownloadJob(job.episodeId, { status: 'gave_up', attempts, lastError: reason });
      return 'gave_up';
    }
    this.deps.store.updateAutoDownloadJob(job.episodeId, {
      attempts,
      lastError: reason,
      nextAttemptAt: this.now() + retryDelaySec(attempts),
    });
    return 'retry';
  }
}
