import React, { useState, useMemo } from 'react';
import { useLibraryData } from '../hooks/useLibraryData';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { InternetBanner } from './InternetBanner';
import { SearchBar } from './SearchBar';
import { AnimeGrid } from './AnimeGrid';
import { EmptyState } from './EmptyState';

export function LibraryApp() {
  const { groups, loading, error, refresh } = useLibraryData();
  const { isOnline } = useNetworkStatus();
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const filteredGroups = useMemo(() => {
    if (!searchQuery.trim()) return groups;
    const q = searchQuery.toLocaleLowerCase('tr');
    return groups.filter((g) => g.animeTitle.toLocaleLowerCase('tr').includes(q));
  }, [groups, searchQuery]);

  const handleCardClick = (key: string) => {
    setExpandedKey((prev) => (prev === key ? null : key));
  };

  const handleGoToWebsite = async () => {
    await window.animecix?.hideLibrary();
  };

  const handleDeleteEpisode = async (episodeId: string, source: 'download' | 'cache') => {
    if (source === 'download') {
      await window.animecix?.deleteDownload(episodeId);
    } else {
      await window.animecix?.deleteCache(episodeId);
    }
    void refresh(true);
  };

  if (loading) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '100vh', background: 'var(--bg-primary)',
      }}>
        <div className="spinner" aria-label="Yükleniyor" />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', height: '100vh', background: 'var(--bg-primary)',
        color: 'var(--text-muted)', fontSize: 14, gap: 8,
      }}>
        <span>Kütüphane yüklenemedi. Uygulamayı yeniden başlatın.</span>
      </div>
    );
  }

  const isWindows = navigator.platform.startsWith('Win');
  const titlebarOffset = isWindows ? 40 : 0;

  return (
    <div style={{
      background: 'var(--bg-primary)',
      height: '100vh',
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
    }}>
      {!isOnline && <div className="drag-region" style={{
        position: 'fixed', top: 0, left: 0, right: 0, height: 48 + titlebarOffset, zIndex: 999,
      }} />}
      {isOnline && <InternetBanner onGoToWebsite={handleGoToWebsite} />}

      <div style={{
        padding: '24px 32px 16px',
        paddingTop: (isOnline ? 72 : 56) + titlebarOffset,
      }}>
        <SearchBar value={searchQuery} onChange={setSearchQuery} />
      </div>

      <div
        className="library-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '0 32px 32px',
        }}
      >
        {filteredGroups.length === 0 ? (
          <EmptyState hasSearch={searchQuery.length > 0} />
        ) : (
          <AnimeGrid
            groups={filteredGroups}
            expandedKey={expandedKey}
            onCardClick={handleCardClick}
            onDeleteEpisode={handleDeleteEpisode}
          />
        )}
      </div>
    </div>
  );
}
