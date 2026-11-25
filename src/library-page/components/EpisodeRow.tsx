import React from 'react';
import { episodeLabel, type LibraryGroupEpisode } from '../types';
import { TypeBadge } from './TypeBadge';

interface Props {
  episode: LibraryGroupEpisode;
  onDelete: (episodeId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function EpisodeRow({ episode, onDelete }: Props) {
  const handlePlay = async () => {
    await window.animecix?.playOfflineEpisode(episode.episodeId);
  };

  const handleDelete = () => {
    onDelete(episode.episodeId);
  };

  const label = episodeLabel(episode);
  const watched = episode.state === 'watched';

  return (
    <div
      style={{
        height: 48, padding: '0 16px',
        display: 'flex', alignItems: 'center', gap: 12,
        borderBottom: '1px solid rgba(255,255,255,0.06)',
        fontSize: 14, fontWeight: 400,
      }}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.04)';
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLElement).style.background = '';
      }}
    >
      <TypeBadge source={episode.source} />

      <span style={{ fontWeight: 600, fontSize: 14, minWidth: 70, opacity: watched ? 0.6 : 1 }}>
        {label}
      </span>

      {watched && (
        <span title="İzlendi" style={{ color: '#4ade80', fontSize: 12, fontWeight: 600 }}>✓ İzlendi</span>
      )}
      {episode.state === 'in_progress' && (
        <span
          title={`%${Math.round(episode.progress * 100)} izlendi`}
          style={{ width: 56, height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.15)', overflow: 'hidden' }}
        >
          <span style={{ display: 'block', width: `${Math.round(episode.progress * 100)}%`, height: '100%', background: 'var(--accent)' }} />
        </span>
      )}
      {episode.autoDownloaded && (
        <span title="Otomatik indirildi" style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 700 }}>OTO</span>
      )}

      <span style={{
        flex: 1, color: 'var(--text-muted)',
        fontSize: 13, fontWeight: 400,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>
        {episode.translator}
      </span>

      <span style={{
        color: 'var(--text-muted)', fontSize: 13, fontWeight: 400,
        minWidth: 60, textAlign: 'right',
      }}>
        {formatBytes(episode.sizeBytes)}
      </span>

      <button
        onClick={handlePlay}
        style={{
          background: 'var(--accent)', color: '#fff',
          fontSize: 13, fontWeight: 600, lineHeight: '1.4',
          padding: '6px 12px', borderRadius: 4,
          marginLeft: 8,
        }}
      >
        {episode.state === 'in_progress' ? 'Devam et' : 'İzle'}
      </button>

      <button
        onClick={handleDelete}
        title="Sil"
        style={{
          background: 'transparent', color: 'var(--text-muted)',
          fontSize: 16, lineHeight: '1',
          padding: '4px 8px', borderRadius: 4,
          cursor: 'pointer',
        }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = '#ef4444'; }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)'; }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        </svg>
      </button>
    </div>
  );
}
