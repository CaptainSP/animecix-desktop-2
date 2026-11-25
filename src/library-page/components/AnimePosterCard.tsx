import React from 'react';
import type { LibraryGroup } from '../types';

interface Props {
  group: LibraryGroup;
  isExpanded: boolean;
  onClick: () => void;
}

export function AnimePosterCard({ group, isExpanded, onClick }: Props) {
  const posterUrl = group.posterPath
    ? `animecix-library://posters/${group.posterPath.split(/[/\\]/).pop() ?? ''}`
    : '';

  return (
    <div
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
      role="button"
      tabIndex={0}
      aria-expanded={isExpanded}
      style={{
        aspectRatio: '2 / 3',
        borderRadius: 8, overflow: 'hidden',
        background: 'var(--bg-secondary)',
        position: 'relative', cursor: 'pointer',
        transition: 'transform 0.15s ease',
        transform: isExpanded ? 'scale(1)' : undefined,
        outline: isExpanded ? '2px solid var(--accent)' : 'none',
      }}
      onMouseEnter={(e) => {
        if (!isExpanded) (e.currentTarget as HTMLElement).style.transform = 'scale(1.03)';
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLElement).style.transform = '';
      }}
    >
      {posterUrl ? (
        <img
          src={posterUrl}
          alt={group.animeTitle}
          loading="lazy"
          style={{
            width: '100%', height: '100%',
            objectFit: 'cover', display: 'block',
          }}
        />
      ) : (
        <div style={{
          width: '100%', height: '100%',
          background: 'var(--bg-secondary)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--text-muted)', fontSize: 32,
        }}>
          {group.animeTitle.charAt(0)}
        </div>
      )}

      {/* Gradient overlay */}
      <div style={{
        position: 'absolute', bottom: 0, left: 0, right: 0,
        height: '60%',
        background: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, transparent 100%)',
        pointerEvents: 'none',
      }} />

      {/* Title */}
      <div style={{
        position: 'absolute', bottom: 8, left: 8, right: 8,
        fontSize: 16, fontWeight: 600, lineHeight: '1.3',
        color: '#f9fafb',
        overflow: 'hidden', textOverflow: 'ellipsis',
        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
      }}>
        {group.animeTitle}
      </div>

      {/* Watched / total chip */}
      <div style={{
        position: 'absolute', top: 8, right: 8,
        fontSize: 12, fontWeight: 600, lineHeight: '1.4',
        padding: '2px 6px', borderRadius: 4,
        background: 'rgba(0,0,0,0.65)',
        color: group.watchedCount === group.episodeCount ? '#4ade80' : '#f9fafb',
      }}>
        {group.watchedCount > 0 ? `${group.watchedCount}/${group.episodeCount} izlendi` : `${group.episodeCount} bölüm`}
      </div>

      {group.autoDownload && (
        <div
          title="Yeni bölümler otomatik indiriliyor"
          style={{
            position: 'absolute', top: 8, left: 8,
            fontSize: 11, fontWeight: 700, lineHeight: '1.4',
            padding: '2px 6px', borderRadius: 4,
            background: 'var(--accent)', color: '#fff',
          }}
        >
          OTO
        </div>
      )}

      {/* Watched share of the downloaded episodes */}
      {group.watchedCount > 0 && (
        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 3, background: 'rgba(255,255,255,0.15)' }}>
          <div style={{
            width: `${Math.round((group.watchedCount / Math.max(1, group.episodeCount)) * 100)}%`,
            height: '100%', background: 'var(--accent)',
          }} />
        </div>
      )}
    </div>
  );
}
