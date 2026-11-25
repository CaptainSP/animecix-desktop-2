// Pure scheduling and disk decisions for the auto-downloader (unit tested).

import type { DiskEpisode } from './autodownload.types';

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/**
 * Backoff between attempts (seconds). A push usually lands before the
 * translator's video is approved/encoded, so early retries are tight and the
 * tail is long. Beyond the table the last step repeats.
 */
const RETRY_STEPS_SEC = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE, 1 * HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR];

/** ~3.5 days of retries; a translator that has not shipped by then is not coming. */
export const MAX_ATTEMPTS = 20;

/**
 * How long to hold out for the preferred translator before taking whatever
 * animecix-js ranks first. The batch endpoint picks its own best candidate
 * and does not (yet) accept a translator hint, so without a deadline a title
 * whose preferred fansub never ships would never download.
 */
export const TRANSLATOR_PATIENCE_SEC = 24 * HOUR;

/** Disk-full jobs re-check this often (the user may free space). */
export const DISK_FULL_RETRY_SEC = 6 * HOUR;

/** Default cap for downloads when the user never set one. */
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024;

/**
 * A watched episode is only removed once it has been idle this long, so the
 * file is not pulled out from under the player during the credits.
 */
export const WATCHED_DELETE_GRACE_SEC = 1 * HOUR;

export function retryDelaySec(attempts: number): number {
  const index = Math.max(0, Math.min(attempts - 1, RETRY_STEPS_SEC.length - 1));
  return RETRY_STEPS_SEC[index];
}

export function normaliseTranslator(name: string | null | undefined): string {
  return (name ?? '').toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();
}

/** True when the resolved source is acceptable given the user's preference and how long we waited. */
export function acceptTranslator(
  preferred: string,
  resolved: string,
  waitedSec: number,
): boolean {
  const want = normaliseTranslator(preferred);
  if (!want) return true;
  if (normaliseTranslator(resolved) === want) return true;
  return waitedSec >= TRANSLATOR_PATIENCE_SEC;
}

export interface DiskPlan {
  /** Auto-downloaded episodes to delete, oldest-watched first. */
  remove: string[];
  /** Whether the new download fits after the removals. */
  fits: boolean;
}

/**
 * Decides what (if anything) to delete before fetching `incomingBytes` more.
 * Only auto-downloaded, watched, idle episodes are ever candidates — manual
 * downloads and unwatched episodes are never deleted behind the user's back.
 * With deleteWatched off nothing is removed and the job waits for space.
 */
/**
 * Size assumed for an episode whose size is not known yet when nothing on disk
 * gives an average. Errs high on purpose: overshooting the user's limit is
 * worse than an auto download waiting one more round.
 */
export const FALLBACK_EPISODE_BYTES = 600 * 1024 * 1024;

/**
 * size_bytes is only written when a download finishes, so queued and running
 * downloads read 0, and batch-download urls carry no size either. Both are
 * estimated from the finished downloads' average (fallback above).
 */
export function estimateEpisodeBytes(episodes: DiskEpisode[]): number {
  const known = episodes.filter((e) => e.sizeBytes > 0);
  if (known.length === 0) return FALLBACK_EPISODE_BYTES;
  return Math.round(known.reduce((sum, e) => sum + e.sizeBytes, 0) / known.length);
}

export function planDiskSpace(
  episodes: DiskEpisode[],
  incomingBytes: number,
  maxBytes: number,
  deleteWatched: boolean,
  now: number,
): DiskPlan {
  const estimate = estimateEpisodeBytes(episodes);
  const sizeOf = (e: DiskEpisode): number => (e.sizeBytes > 0 ? e.sizeBytes : estimate);
  let used = episodes.reduce((sum, e) => sum + sizeOf(e), 0);
  const need = incomingBytes > 0 ? incomingBytes : estimate;
  if (used + need <= maxBytes) return { remove: [], fits: true };
  if (!deleteWatched) return { remove: [], fits: false };

  const candidates = removableWatched(episodes, now);
  const remove: string[] = [];
  for (const ep of candidates) {
    if (used + need <= maxBytes) break;
    remove.push(ep.episodeId);
    used -= sizeOf(ep);
  }
  return { remove, fits: used + need <= maxBytes };
}

/** Auto-downloaded + watched + idle past the grace period, oldest watch first. */
export function removableWatched(episodes: DiskEpisode[], now: number): DiskEpisode[] {
  return episodes
    .filter((e) => e.autoDownloaded && e.watched && now - e.watchedAt >= WATCHED_DELETE_GRACE_SEC)
    .sort((a, b) => a.watchedAt - b.watchedAt);
}
