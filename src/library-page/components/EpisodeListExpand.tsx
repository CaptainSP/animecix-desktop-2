import React, { useEffect, useRef, useState } from 'react';
import { episodeLabel, type LibraryGroup } from '../types';
import { EpisodeRow } from './EpisodeRow';

interface Props {
  group: LibraryGroup;
  onDeleteEpisode: (episodeId: string, source: 'download' | 'cache') => void;
}

export function EpisodeListExpand({ group, onDeleteEpisode }: Props) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState(0);
  const { episodes } = group;
  const next = episodes.find((ep) => ep.episodeId === group.nextEpisodeId) ?? null;

  useEffect(() => {
    if (contentRef.current) {
      setMaxHeight(contentRef.current.scrollHeight);
    }
  }, [episodes]);

  return (
    <div style={{
      gridColumn: '1 / -1',
      background: 'var(--bg-secondary)',
      borderTop: '2px solid var(--accent)',
      borderRadius: '0 0 8px 8px',
      overflow: 'hidden',
      maxHeight: maxHeight > 0 ? maxHeight : 'none',
      transition: 'max-height 250ms ease',
    }}>
      <div ref={contentRef}>
        {next && (
          <div style={{
            padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12,
            borderBottom: '1px solid rgba(255,255,255,0.08)',
          }}>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Sıradaki bölüm</span>
            <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>{episodeLabel(next)}</span>
            <button
              onClick={() => void window.animecix?.playOfflineEpisode(next.episodeId)}
              style={{
                background: 'var(--accent)', color: '#fff',
                fontSize: 13, fontWeight: 600, lineHeight: '1.4',
                padding: '6px 14px', borderRadius: 4,
              }}
            >
              {group.nextIsResume ? 'Devam et' : 'İzle'}
            </button>
          </div>
        )}
        {episodes.length === 0 ? (
          <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 14 }}>
            Bu anime için bölüm bulunamadı.
          </div>
        ) : (
          episodes.map((ep) => (
            <EpisodeRow key={ep.episodeId} episode={ep} onDelete={(id) => onDeleteEpisode(id, ep.source)} />
          ))
        )}
      </div>
    </div>
  );
}
