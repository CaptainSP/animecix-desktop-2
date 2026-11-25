// Turns a new-episode push into (titleId, season, episode).
//
// animecix-js mobile-notifications-controller.notifyEpisode sends no structured
// data, only `lin` = https://animecix.tv/titles/<id>/season/<s>/episode/<e>
// (normalisePushMessage re-hosts it onto the site origin). The path is the
// contract, so it is parsed strictly: anything else is not an episode push.

export interface EpisodeRef {
  titleId: string;
  season: number;
  episode: number;
}

const EPISODE_PATH = /^\/titles\/(\d{1,12})\/season\/(\d{1,4}(?:\.\d{1,2})?)\/episode\/(\d{1,5}(?:\.\d{1,2})?)\/?$/;

export function parseEpisodeLink(url: string | null | undefined): EpisodeRef | null {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = EPISODE_PATH.exec(pathname);
  if (!match) return null;
  const season = Number(match[2]);
  const episode = Number(match[3]);
  if (!Number.isFinite(season) || !Number.isFinite(episode) || episode <= 0) return null;
  return { titleId: match[1], season, episode };
}

/**
 * Same key the website (player.component getIdentifier) and animecix-js
 * batch-download use, so an auto download counts as "available offline".
 */
export function episodeIdFor(ref: EpisodeRef): string {
  return ref.episode ? `${ref.titleId}_${ref.season}_${ref.episode}` : ref.titleId;
}

/** Inverse of episodeIdFor; null for ids that are not `<title>_<season>_<episode>`. */
export function parseEpisodeId(episodeId: string): EpisodeRef | null {
  const match = /^(\d{1,12})_(\d{1,4}(?:\.\d{1,2})?)_(\d{1,5}(?:\.\d{1,2})?)$/.exec(episodeId);
  if (!match) return null;
  return { titleId: match[1], season: Number(match[2]), episode: Number(match[3]) };
}
