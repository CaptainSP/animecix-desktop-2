// UX-ROADMAP step 13 — desktop auto-download + smart offline library.

/** 'best' = highest available; a number string = highest at or below that height. */
export type QualityPref = 'best' | `${number}`;

export interface AutoDownloadPref {
  titleId: string;
  enabled: boolean;
  /** Preferred translator (fansub) name; '' = no preference. */
  translator: string;
  quality: QualityPref;
  titleName: string;
}

export interface AutoDownloadSettings {
  /** Cap for all downloaded episodes (manual + auto), in bytes. */
  maxBytes: number;
  /** Delete auto-downloaded episodes once they are watched. */
  deleteWatched: boolean;
}

export type AutoDownloadJobStatus = 'pending' | 'enqueued' | 'done' | 'cancelled' | 'gave_up';

export interface AutoDownloadJob {
  episodeId: string;
  titleId: string;
  season: number;
  episode: number;
  status: AutoDownloadJobStatus;
  attempts: number;
  /** Unix seconds. */
  nextAttemptAt: number;
  lastError: string;
  /** Unix seconds. */
  createdAt: number;
}

/** What StorageService provides to the auto-downloader (SQLite in prod, a fake in tests). */
export interface AutoDownloadStore {
  getAutoDownloadPref(titleId: string): AutoDownloadPref | null;
  setAutoDownloadPref(pref: AutoDownloadPref): void;
  getAutoDownloadSettings(): AutoDownloadSettings;
  setAutoDownloadSettings(settings: Partial<AutoDownloadSettings>): void;
  getAutoDownloadJob(episodeId: string): AutoDownloadJob | null;
  /** Insert if missing; returns false when a row already existed. */
  insertAutoDownloadJob(job: { episodeId: string; titleId: string; season: number; episode: number; now: number }): boolean;
  updateAutoDownloadJob(episodeId: string, patch: Partial<Pick<AutoDownloadJob, 'status' | 'attempts' | 'nextAttemptAt' | 'lastError'>>): void;
  getDueAutoDownloadJobs(now: number): AutoDownloadJob[];
  listAutoDownloadJobs(): AutoDownloadJob[];
  markAutoDownloaded(episodeId: string): void;
  /** Most recent translator used for a downloaded episode of this title, '' if none. */
  getLastTranslatorForTitle(titleId: string): string;
  isEpisodeOffline(episodeId: string): boolean;
  /** Downloaded episodes with sizes, for the disk policy. */
  getDownloadedEpisodes(): DiskEpisode[];
}

export interface DiskEpisode {
  episodeId: string;
  sizeBytes: number;
  autoDownloaded: boolean;
  watched: boolean;
  /** Unix seconds of the last progress report; 0 if never played. */
  watchedAt: number;
  createdAt: number;
}

/** One resolved source from animecix-js /secure/batch-download/:titleId/videos. */
export interface ResolvedEpisode {
  episodeId: string;
  season: number;
  episode: number;
  downloadTitle: string;
  translator: string;
  urls: { label: string; url: string; size?: number }[];
  subs: { language: string; url: string }[];
  titleName: string;
  poster: string;
}

export type ResolveResult =
  | { kind: 'ok'; video: ResolvedEpisode }
  /** Episode has no (approved / encoded) video yet — retry later. */
  | { kind: 'missing'; reason: string }
  /** Not signed in on the site — retry later, user may log in. */
  | { kind: 'auth' }
  | { kind: 'error'; message: string };
