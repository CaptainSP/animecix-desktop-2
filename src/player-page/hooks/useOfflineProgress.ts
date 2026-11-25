import { useEffect, type RefObject } from 'react';
import type { MediaPlayerInstance } from '@vidstack/react';

// UX-ROADMAP step 13: offline playback progress → main process (library
// watched / in-progress state + history/MAL sync queue), and "Devam et"
// resume. Offline the player is the top-level document under tau-player://
// with the preload bridge, so it calls window.animecix directly; online it
// never runs (the site reports history itself).

/** Report cadence while playing. */
const REPORT_INTERVAL_MS = 15 * 1000;
/** Resume only when meaningfully into the episode. */
const RESUME_MIN_SEC = 10;

interface OfflineBridge {
  reportOfflineProgress?: (p: { episodeId: string; time: number; duration: number }) => Promise<boolean>;
  getOfflineProgress?: (episodeId: string) => Promise<{ position: number; duration: number; watched: boolean } | null>;
}

function bridge(): OfflineBridge | undefined {
  return (window as unknown as { animecix?: OfflineBridge }).animecix;
}

export function useOfflineProgress(
  playerRef: RefObject<MediaPlayerInstance | null>,
  episodeId: string | undefined,
  enabled: boolean,
): void {
  useEffect(() => {
    const api = bridge();
    if (!enabled || !episodeId || !api?.reportOfflineProgress) return;

    let resumed = false;
    const report = () => {
      const player = playerRef.current;
      if (!player) return;
      const time = player.currentTime;
      const duration = player.duration;
      if (!Number.isFinite(time) || time <= 0) return;
      void api.reportOfflineProgress?.({ episodeId, time, duration: Number.isFinite(duration) ? duration : 0 }).catch(() => undefined);
    };

    const resume = async () => {
      if (resumed) return;
      resumed = true;
      try {
        const saved = await api.getOfflineProgress?.(episodeId);
        const player = playerRef.current;
        if (player && saved && !saved.watched && saved.position >= RESUME_MIN_SEC && player.currentTime < 1) {
          player.currentTime = saved.position;
        }
      } catch { /* non-fatal: start from the beginning */ }
    };

    const interval = setInterval(() => {
      if (playerRef.current && !playerRef.current.paused) report();
    }, REPORT_INTERVAL_MS);
    const unsubs: (() => void)[] = [];
    const attach = () => {
      const player = playerRef.current;
      if (!player || unsubs.length) return;
      unsubs.push(player.listen('can-play', () => void resume()));
      unsubs.push(player.listen('pause', report));
      unsubs.push(player.listen('ended', report));
    };
    attach();
    const attachTimer = setInterval(attach, 500);
    window.addEventListener('pagehide', report);

    return () => {
      report();
      clearInterval(interval);
      clearInterval(attachTimer);
      window.removeEventListener('pagehide', report);
      unsubs.forEach((u) => u());
    };
  }, [playerRef, episodeId, enabled]);
}
