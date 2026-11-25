import { useState, useEffect, useCallback } from 'react';
import type { LibraryAnime, LibraryEpisode, LibraryGroup } from '../types';

declare global {
  interface Window {
    animecix?: {
      getLibraryAnimes: () => Promise<LibraryAnime[]>;
      getLibraryEpisodes: (animeTitle: string) => Promise<LibraryEpisode[]>;
      getLibraryGroups?: () => Promise<LibraryGroup[]>;
      showLibrary: () => Promise<void>;
      hideLibrary: () => Promise<void>;
      playOfflineEpisode: (episodeId: string) => Promise<void>;
      deleteDownload: (episodeId: string) => Promise<void>;
      deleteCache: (episodeId: string) => Promise<void>;
      isOnline: () => boolean;
    };
  }
}

/** Library grouped by title_id with watch state (UX-ROADMAP step 13). */
export function useLibraryData() {
  const [groups, setGroups] = useState<LibraryGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const result = await window.animecix?.getLibraryGroups?.();
      setGroups(result ?? []);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // The overlay stays mounted between openings; refetch when it is shown
    // again so progress from the last offline session is reflected.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [refresh]);

  return { groups, loading, error, refresh };
}
