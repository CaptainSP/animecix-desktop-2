// Library types -- mirrors animecix-api.d.ts LibraryAnime / LibraryEpisode / LibraryGroup
// Keep in sync with types/animecix-api.d.ts and src/library/library-groups.ts

export interface LibraryAnime {
  animeTitle: string;
  posterPath: string;
  episodeCount: number;
}

export interface LibraryEpisode {
  episodeId: string;
  animeTitle: string;
  seasonNumber: string;
  episodeNumber: string;
  translator: string;
  source: 'download' | 'cache';
  sizeBytes: number;
  createdAt: number;
  offlineUrl: string;
}

export type EpisodeWatchState = 'unwatched' | 'in_progress' | 'watched';

export interface LibraryGroupEpisode extends LibraryEpisode {
  state: EpisodeWatchState;
  /** 0..1 */
  progress: number;
  autoDownloaded: boolean;
}

export interface LibraryGroup {
  key: string;
  titleId: string | null;
  animeTitle: string;
  posterPath: string;
  episodeCount: number;
  watchedCount: number;
  sizeBytes: number;
  lastActivity: number;
  nextEpisodeId: string | null;
  nextIsResume: boolean;
  autoDownload: boolean;
  episodes: LibraryGroupEpisode[];
}

export function episodeLabel(ep: Pick<LibraryEpisode, 'seasonNumber' | 'episodeNumber'>): string {
  return ep.seasonNumber ? `S${ep.seasonNumber}E${ep.episodeNumber}` : `Bölüm ${ep.episodeNumber}`;
}
