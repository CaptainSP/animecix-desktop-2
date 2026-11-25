// OfflineSyncService — offline playback progress → library state + a durable
// queue that reports to animecix-js when the app is back online.
//
// Never calls animecix-history: it is IP-allowlisted for the API server, so
// everything goes through animecix-js's existing /secure/history endpoints,
// exactly the ones the site uses (report-current-time, put-title).
//
// MAL: put-title makes animecix-js queue `update-mal-title` with attempts:1.
// The insert-once row (UNIQUE kind+episode+user) means an offline episode is
// reported to put-title — and so to MAL — once, however often it is replayed.

import { parseEpisodeId } from '../autodownload/episode-link';
import type { PostResult } from '../autodownload/site-api';
import type { OfflineSyncStore, SyncAccount, SyncItem } from './offline-sync.types';

const MS_PER_SECOND = 1000;

/** A film's download id is the bare title id (episodeIdFor without an episode). */
const FILM_ID = /^\d{1,12}$/;

/** Watched = ≥ 90 % played or within the last 90 s (credits). */
const WATCHED_RATIO = 0.9;
const WATCHED_TAIL_SEC = 90;

/** Durations above this are bogus (animecix-js accepts ≤ 6 h). */
const MAX_DURATION_SEC = 6 * 60 * 60;

const MINUTE = 60;

/**
 * Films mirror the site's player.service logTimeWatched: ≥ 95 % played or the
 * first minute is reported as time 0 ("finished" / "not really started").
 */
const SITE_FULLY_WATCHED_RATIO = 0.95;
const SITE_MIN_REPORTED_SEC = 60;
const RETRY_STEPS_SEC = [1 * MINUTE, 5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
/** put_title gives up after this many failures (≈ several days offline is fine: offline ≠ failure). */
const MAX_PUT_TITLE_ATTEMPTS = 30;
const MAX_PROGRESS_ATTEMPTS = 10;

export function isWatched(position: number, duration: number): boolean {
  if (!(duration > 0) || !(position >= 0)) return false;
  return position / duration >= WATCHED_RATIO || duration - position <= WATCHED_TAIL_SEC;
}

export interface OfflineSyncDeps {
  store: OfflineSyncStore;
  post: (path: string, body: unknown) => Promise<PostResult>;
  isOnline: () => boolean;
  /** Unix seconds. */
  now?: () => number;
  /** Fired when an episode first becomes watched (auto-download cleanup hook). */
  onWatched?: (episodeId: string) => void;
}

export interface ProgressReport {
  episodeId: string;
  time: number;
  duration: number;
}

export class OfflineSyncService {
  private flushing = false;
  /** Bumped on every account change; a flush started under an older one stops. */
  private accountEpoch = 0;
  private reflush = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private now: () => number;

  constructor(private deps: OfflineSyncDeps) {
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    deps.store.resolveInterruptedSends();
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setAccount(account: SyncAccount | null): void {
    const before = this.deps.store.getSyncAccount();
    this.deps.store.setSyncAccount(account);
    if (before?.userId !== account?.userId) {
      this.accountEpoch++;
      // A running flush stops at its next item; the new account gets its own.
      if (this.flushing && account) this.reflush = true;
    }
    if (account) void this.flush();
  }

  /** Called by the offline player (via preload) every few seconds and on pause/end. */
  report(input: ProgressReport): boolean {
    const ref = parseEpisodeId(input.episodeId);
    const isFilm = !ref && FILM_ID.test(input.episodeId);
    const time = Number(input.time);
    const duration = Number(input.duration);
    if ((!ref && !isFilm) || !Number.isFinite(time) || time < 0 || !Number.isFinite(duration) || duration < 0 || duration > MAX_DURATION_SEC) {
      return false;
    }
    const { store } = this.deps;
    const now = this.now();
    const previous = store.getWatchProgress(input.episodeId);
    const watched = (previous?.watched ?? false) || isWatched(time, duration);
    store.upsertWatchProgress({
      episodeId: input.episodeId,
      position: time,
      duration: duration || previous?.duration || 0,
      watched,
      updatedAt: now,
    });

    const account = store.getSyncAccount();
    if (isFilm && account?.recordHistory) {
      this.queueFilm(input.episodeId, account.userId, time, duration, watched && !previous?.watched, now);
    }
    if (ref && account?.recordHistory) {
      store.upsertProgressSync(input.episodeId, account.userId, JSON.stringify({
        titleId: Number(ref.titleId),
        seasonNumber: ref.season,
        episodeNumber: ref.episode,
        // history keeps current_time in MILLISECONDS (the site posts timeWatched * 1000
        // and divides on resume); duration stays in seconds.
        time: Math.round(time * MS_PER_SECOND),
        ...(duration > 0 ? { duration } : {}),
      }), now);
      if (watched && !previous?.watched) {
        store.insertPutTitleSync(input.episodeId, account.userId, JSON.stringify(this.putTitleBody(input.episodeId)), now);
      }
    }
    if (watched && !previous?.watched) this.deps.onWatched?.(input.episodeId);
    return true;
  }

  /**
   * Films use the exact bodies the site sends for a movie video, whose
   * season_num/episode_num are null: report-current-time with
   * seasonNumber/episodeNumber null (time in ms, site's 95 %/60 s rule) and,
   * once watched, put-title with videos[0] episode_num null (animecix-js then
   * calls the MAL update with that, attempts:1 — same as the site).
   */
  private queueFilm(episodeId: string, userId: string, time: number, duration: number, becameWatched: boolean, now: number): void {
    const { store } = this.deps;
    const titleId = Number(episodeId);
    const fullyWatched = duration > 0 && time >= SITE_FULLY_WATCHED_RATIO * duration;
    const reported = fullyWatched || time < SITE_MIN_REPORTED_SEC ? 0 : time;
    store.upsertProgressSync(episodeId, userId, JSON.stringify({
      titleId,
      seasonNumber: null,
      episodeNumber: null,
      time: Math.round(reported * MS_PER_SECOND),
      ...(duration > 0 ? { duration: Math.round(duration) } : {}),
    }), now);
    if (becameWatched) {
      const info = store.getEpisodeInfo(episodeId);
      store.insertPutTitleSync(episodeId, userId, JSON.stringify({
        id: titleId,
        name: info?.animeTitle ?? '',
        poster: info?.posterUrl ?? '',
        date: now * 1000,
        offline: true,
        season: null,
        seasons: null,
        videos: [{ title_id: titleId, season_num: null, episode_num: null }],
      }), now);
    }
  }

  /**
   * Minimal Title document for history's put_title (validate.ts needs id +
   * videos[0] as object; animecix-js reads videos[0].episode_num for MAL).
   */
  private putTitleBody(episodeId: string): Record<string, unknown> {
    const ref = parseEpisodeId(episodeId);
    const info = this.deps.store.getEpisodeInfo(episodeId);
    const titleId = Number(ref?.titleId);
    return {
      id: titleId,
      name: info?.animeTitle ?? '',
      poster: info?.posterUrl ?? '',
      date: this.now() * 1000,
      offline: true,
      videos: [{ title_id: titleId, season_num: ref?.season, episode_num: ref?.episode }],
    };
  }

  /** Sends due items for the current account. Re-entrant calls are no-ops. */
  async flush(): Promise<number> {
    if (this.flushing || !this.deps.isOnline()) return 0;
    const account = this.deps.store.getSyncAccount();
    if (!account) return 0;
    this.flushing = true;
    const epoch = this.accountEpoch;
    let sent = 0;
    try {
      // put_title first: it is the one that cannot be repeated.
      const items = this.deps.store
        .getDueSyncItems(account.userId, this.now())
        .sort((a, b) => (a.kind === b.kind ? a.id - b.id : a.kind === 'put_title' ? -1 : 1));
      for (const item of items) {
        // Signed out / switched account mid-way: the request would carry the
        // new account's cookie, so the rest waits for its own account.
        if (epoch !== this.accountEpoch || this.deps.store.getSyncAccount()?.userId !== item.userId) break;
        const ok = await this.send(item);
        if (ok) sent++;
        // Offline again or logged out mid-way: stop and keep the rest pending.
        if (!this.deps.isOnline()) break;
      }
    } finally {
      this.flushing = false;
    }
    if (this.reflush) {
      this.reflush = false;
      void this.flush();
    }
    return sent;
  }

  private async send(item: SyncItem): Promise<boolean> {
    const { store } = this.deps;
    let body: unknown;
    try {
      body = JSON.parse(item.payload);
    } catch {
      store.updateSyncItem(item.id, { status: 'failed', lastError: 'bad_payload' });
      return false;
    }
    const path = item.kind === 'put_title' ? '/secure/history/put-title' : '/secure/history/report-current-time';
    // 'sending' first: if the app dies mid-request, resolveInterruptedSends
    // treats the put_title as sent rather than risk a second MAL update.
    store.updateSyncItem(item.id, { status: 'sending' });
    const result = await this.deps.post(path, body);
    if (result.kind === 'ok') {
      store.updateSyncItem(item.id, { status: 'done', lastError: '' });
      return true;
    }

    const attempts = item.attempts + 1;
    const max = item.kind === 'put_title' ? MAX_PUT_TITLE_ATTEMPTS : MAX_PROGRESS_ATTEMPTS;
    // 4xx other than 401/403/429 is a validation reject — repeating will not help.
    const permanent = result.kind === 'http' && result.status >= 400 && result.status < 500
      && ![401, 403, 408, 429].includes(result.status);
    if (permanent || attempts >= max) {
      store.updateSyncItem(item.id, { status: 'failed', attempts, lastError: result.kind === 'http' ? `http_${result.status}` : result.kind });
      return false;
    }
    const step = RETRY_STEPS_SEC[Math.min(attempts - 1, RETRY_STEPS_SEC.length - 1)];
    store.updateSyncItem(item.id, {
      status: 'pending',
      attempts,
      nextAttemptAt: this.now() + step,
      lastError: result.kind === 'http' ? `http_${result.status}` : result.kind,
    });
    return false;
  }
}
