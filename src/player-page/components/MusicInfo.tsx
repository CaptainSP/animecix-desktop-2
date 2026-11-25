import { useMediaState } from '@vidstack/react';
import type { MusicData, SkipMeta } from '../types';
import { findActiveSong, safeSongLinks } from '../features/skipSegments';
import './MusicInfo.css';

interface MusicInfoProps {
  meta: SkipMeta | null;
}

export function MusicInfo({ meta }: MusicInfoProps) {
  const currentTime = useMediaState('currentTime');

  if (!meta) return null;

  let activeMusic: MusicData | null = null;

  const intro = meta.intro as { from: number; to: number } | undefined;
  const outro = meta.outro as { from: number; to: number } | undefined;
  const introMusic = meta.music as MusicData | undefined;
  const outroMusic = meta.outro_music as MusicData | undefined;

  if (intro && introMusic && currentTime >= intro.from && currentTime < intro.to) {
    activeMusic = introMusic;
  } else if (outro && outroMusic && currentTime >= outro.from && currentTime < outro.to) {
    activeMusic = outroMusic;
  } else {
    // In-episode songs (UX-ROADMAP step 9): same card, from meta.songs[].
    activeMusic = findActiveSong(meta as Record<string, unknown>, currentTime);
  }

  if (!activeMusic) return null;
  activeMusic = safeSongLinks(activeMusic);

  return (
    <div className="music-info">
      <div className="music-info-content">
        {activeMusic.cover_art && (
          <img
            className="music-info-cover"
            src={activeMusic.cover_art}
            alt={activeMusic.title}
          />
        )}
        <div className="music-info-text">
          <span className="music-info-title">{activeMusic.title}</span>
          <span className="music-info-artist">{activeMusic.artist}</span>
        </div>
        <div className="music-info-bars">
          <span className="bar bar-1" />
          <span className="bar bar-2" />
          <span className="bar bar-3" />
        </div>
      </div>
      {activeMusic.spotify_url && (
        <a
          className="music-info-link"
          href={activeMusic.spotify_url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
            <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
          </svg>
        </a>
      )}
    </div>
  );
}
