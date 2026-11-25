// Smart offline library (UX-ROADMAP step 13): groups downloaded/cached
// episodes by title_id (falling back to the stored anime title for legacy
// ids), attaches watch state and picks "Sıradaki bölüm".
//
// Why title_id: anime_title is whatever string the site sent at download time
// and differs between single and batch downloads or after a rename, which
// split one show into several library cards.

import { parseEpisodeId } from '../autodownload/episode-link';

export interface LibraryRow {
  episodeId: string;
  animeTitle: string;
  seasonNumber: string;
  episodeNumber: string;
  translator: string;
  source: 'download' | 'cache';
  sizeBytes: number;
  createdAt: number;
  posterPath: string;
  position: number;
  duration: number;
  watched: boolean;
  watchedAt: number;
  autoDownloaded: boolean;
}

export type EpisodeWatchState = 'unwatched' | 'in_progress' | 'watched';

export interface LibraryGroupEpisode {
  episodeId: string;
  animeTitle: string;
  seasonNumber: string;
  episodeNumber: string;
  translator: string;
  source: 'download' | 'cache';
  sizeBytes: number;
  createdAt: number;
  offlineUrl: string;
  state: EpisodeWatchState;
  /** 0..1 */
  progress: number;
  autoDownloaded: boolean;
}

export interface LibraryGroup {
  /** title_id when known, else `name:<animeTitle>`. */
  key: string;
  titleId: string | null;
  animeTitle: string;
  posterPath: string;
  episodeCount: number;
  watchedCount: number;
  sizeBytes: number;
  /** Most recent offline activity (progress or download), unix seconds. */
  lastActivity: number;
  /** In-progress episode, else first unwatched after the last watched one. */
  nextEpisodeId: string | null;
  nextIsResume: boolean;
  /** Auto-download preference is on for this title. */
  autoDownload: boolean;
  episodes: LibraryGroupEpisode[];
}

/** Below this much played an episode still counts as not started. */
const STARTED_MIN_SEC = 10;

export function watchState(row: Pick<LibraryRow, 'position' | 'watched'>): EpisodeWatchState {
  if (row.watched) return 'watched';
  if (row.position >= STARTED_MIN_SEC) return 'in_progress';
  return 'unwatched';
}

function num(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

export function buildLibraryGroups(rows: LibraryRow[], autoTitles: Set<string> = new Set()): LibraryGroup[] {
  const groups = new Map<string, { titleId: string | null; rows: LibraryRow[] }>();
  for (const row of rows) {
    const titleId = parseEpisodeId(row.episodeId)?.titleId ?? null;
    const key = titleId ?? `name:${row.animeTitle}`;
    const group = groups.get(key) ?? { titleId, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const result: LibraryGroup[] = [];
  for (const [key, group] of groups) {
    const sorted = [...group.rows].sort(
      (a, b) => num(a.seasonNumber) - num(b.seasonNumber) || num(a.episodeNumber) - num(b.episodeNumber),
    );
    const episodes: LibraryGroupEpisode[] = sorted.map((r) => ({
      episodeId: r.episodeId,
      animeTitle: r.animeTitle,
      seasonNumber: r.seasonNumber,
      episodeNumber: r.episodeNumber,
      translator: r.translator,
      source: r.source,
      sizeBytes: r.sizeBytes,
      createdAt: r.createdAt,
      offlineUrl: `animecix-offline://episode/${r.episodeId}/video`,
      state: watchState(r),
      progress: r.duration > 0 ? Math.min(1, r.position / r.duration) : 0,
      autoDownloaded: r.autoDownloaded,
    }));

    const { nextEpisodeId, nextIsResume } = pickNext(episodes, sorted);
    // The newest title string wins (a rename shows the current name).
    const newest = [...group.rows].sort((a, b) => b.createdAt - a.createdAt)[0];
    result.push({
      key,
      titleId: group.titleId,
      animeTitle: newest.animeTitle,
      posterPath: sorted.map((r) => r.posterPath).filter(Boolean).pop() ?? '',
      episodeCount: episodes.length,
      watchedCount: episodes.filter((e) => e.state === 'watched').length,
      sizeBytes: sorted.reduce((s, r) => s + r.sizeBytes, 0),
      lastActivity: Math.max(...sorted.map((r) => Math.max(r.watchedAt, r.createdAt))),
      nextEpisodeId,
      nextIsResume,
      autoDownload: group.titleId ? autoTitles.has(group.titleId) : false,
      episodes,
    });
  }

  // Recently touched shows first — that is what the user comes back for.
  return result.sort((a, b) => b.lastActivity - a.lastActivity || a.animeTitle.localeCompare(b.animeTitle, 'tr'));
}

function pickNext(
  episodes: LibraryGroupEpisode[],
  rows: LibraryRow[],
): { nextEpisodeId: string | null; nextIsResume: boolean } {
  // Most recently touched in-progress episode → "Devam et".
  let resume: { id: string; at: number } | null = null;
  episodes.forEach((ep, i) => {
    if (ep.state === 'in_progress' && (!resume || rows[i].watchedAt > resume.at)) {
      resume = { id: ep.episodeId, at: rows[i].watchedAt };
    }
  });
  if (resume) return { nextEpisodeId: (resume as { id: string }).id, nextIsResume: true };

  let lastWatched = -1;
  episodes.forEach((ep, i) => {
    if (ep.state === 'watched') lastWatched = i;
  });
  const next = episodes.slice(lastWatched + 1).find((ep) => ep.state !== 'watched');
  return { nextEpisodeId: next?.episodeId ?? null, nextIsResume: false };
}
