import { useEffect, useRef } from 'react';
import type { MediaPlayerInstance } from '@vidstack/react';
import { postToParent } from '../hooks/useParentMessages';
import type { PlayerFeatures } from './playerFeatures';
import { endingStart } from './skipSegments';
import { SEEK_FLUSH_INTERVAL_MS, seekCollector } from './seekCollector';

/**
 * Newer parent ↔ player messages (UX-ROADMAP steps 1, 3, 4, 5, 8, 12, 13, 14, 16),
 * kept out of useParentMessages so the two player copies' long legacy chains
 * stay untouched. Message shapes are listed in the scratchpad CONTRACTS.md
 * ("Oynatıcı mesajları") and in tau-website/CLAUDE.md.
 *
 * Byte-identical in tau-website and animecix-v2.
 */

export interface BridgeHandlers {
  /** `{action:'captureFrame'}` — site keyboard shortcut for "Sahneyi yorumla". */
  onCaptureFrame?: () => void;
  /** `{action:'momentComments', items}` — raw, validated by the receiver. */
  onMomentComments?: (items: unknown) => void;
  /** `{action:'openClip', start, end}` — desktop clip mode. */
  onOpenClip?: (start: number, end: number) => void;
  /** `{action:'clipAllowed', value}` — signed-in active member. */
  onClipAllowed?: (value: boolean) => void;
  /** `{action:'rewatchMap', ...}` — the whole raw message, validated by the receiver. */
  onRewatchMap?: (message: unknown) => void;
  /** `{action:'sceneMarkers', markers}` — raw, validated by the receiver. */
  onSceneMarkers?: (markers: unknown) => void;
  /** `{action:'outroCard', ...}` — the whole raw message, validated by the receiver. */
  onOutroCard?: (message: unknown) => void;
  /** `{action:'reactionsHere', ...}` — the whole raw message, validated by the receiver. */
  onReactionsHere?: (message: unknown) => void;
}

/** Sends `{action:'features', ...}` once per load and again when it changes. */
export function useFeatureHandshake(features: PlayerFeatures): void {
  const signature = JSON.stringify(features);
  useEffect(() => {
    postToParent('features', JSON.parse(signature) as Record<string, unknown>);
  }, [signature]);
}

export function useBridgeMessages(
  playerRef: React.RefObject<MediaPlayerInstance | null>,
  handlers: BridgeHandlers
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      // Only the embedding page drives the player.
      if (event.source !== window.parent || window.parent === window) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      const current = handlersRef.current;
      const player = playerRef.current;

      switch (data.action) {
        case 'getPlayerTime':
          // "Şu anı ekle": the exact playhead, not the last 1 s tick.
          postToParent('playerTime', {
            time: player?.currentTime ?? 0,
            duration: player?.duration ?? 0,
            paused: player?.paused ?? true,
            requestId: data.requestId ?? null,
          });
          break;
        case 'captureFrame':
          current.onCaptureFrame?.();
          break;
        case 'momentComments':
          current.onMomentComments?.(data.items);
          break;
        case 'openClip': {
          const start = Number(data.start);
          const end = Number(data.end);
          if (Number.isFinite(start) && Number.isFinite(end)) current.onOpenClip?.(start, end);
          break;
        }
        case 'rewatchMap':
          current.onRewatchMap?.(data);
          break;
        case 'sceneMarkers':
          current.onSceneMarkers?.(data.markers);
          break;
        case 'outroCard':
          current.onOutroCard?.(data);
          break;
        case 'reactionsHere':
          current.onReactionsHere?.(data);
          break;
        case 'clipAllowed':
          current.onClipAllowed?.(data.value === true);
          break;
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [playerRef]);
}

/**
 * Tells the site where the ending starts according to the skip markers
 * (`{action:'outroStart', tauId, time}`; time null = no ending marker), once
 * per episode and again when the markers or the duration arrive. The site
 * prefers the song data's ED `at` and falls back to `ended`.
 */
export function useOutroStartReport(
  enabled: boolean,
  tauId: string | undefined,
  meta: Record<string, unknown> | null | undefined,
  duration: number | undefined
): void {
  const time = endingStart(meta, duration);
  useEffect(() => {
    if (!enabled || !tauId) return;
    postToParent('outroStart', { tauId, time });
  }, [enabled, tauId, time]);
}

/**
 * The `?vid=` (site video id) of the episode on screen. changeVideo swaps
 * episodes inside the same document, so the page URL's vid only describes
 * the first one; later ones come from the vid each changeVideo carried.
 * Unknown → undefined, and the site falls back to matching the tau id.
 */
export function vidForEpisode(
  tauId: string | undefined,
  initial: { id: string | undefined; vid: string | undefined },
  switched: ReadonlyMap<string, string | undefined>
): string | undefined {
  if (!tauId) return undefined;
  if (switched.has(tauId)) return switched.get(tauId);
  if (switched.size === 0 || tauId === initial.id) return initial.vid;
  return undefined;
}

export interface SeekReportingOptions {
  enabled: boolean;
  tauId: string | undefined;
  vid: string | undefined;
}

/**
 * Step 1 client side: watches the <video> for the viewer's seeks and posts
 * `{action:'seekBatch'}` every minute, on episode change and on pagehide.
 * The site forwards it to animecix-js; the iframe never calls an API itself.
 */
export function useSeekReporting(
  playerRef: React.RefObject<MediaPlayerInstance | null>,
  { enabled, tauId, vid }: SeekReportingOptions
): void {
  const lastTimeRef = useRef(0);
  const seekingRef = useRef(false);
  const episodeRef = useRef({ tauId, vid, duration: 0 });

  useEffect(() => {
    seekCollector.enabled = enabled;
  }, [enabled]);

  useEffect(() => {
    function flush() {
      const events = seekCollector.drain();
      const episode = episodeRef.current;
      if (events.length === 0 || !episode.tauId || !seekCollector.enabled) return;
      postToParent('seekBatch', {
        tauId: episode.tauId,
        videoId: episode.vid ?? null,
        duration: Math.round(episode.duration || playerRef.current?.duration || 0),
        events,
      });
    }

    // A new episode: report what the previous one collected, then start over.
    if (episodeRef.current.tauId !== tauId) {
      flush();
      seekCollector.reset();
      lastTimeRef.current = 0;
    }
    episodeRef.current = { tauId, vid, duration: 0 };

    // <video> events do not bubble; catch them on the way down.
    function onTimeUpdate(event: Event) {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement)) return;
      if (!seekingRef.current) lastTimeRef.current = video.currentTime;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        episodeRef.current.duration = video.duration;
      }
    }
    function onSeeking(event: Event) {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement)) return;
      seekingRef.current = true;
      seekCollector.onSeek(lastTimeRef.current, video.currentTime);
    }
    function onSeeked(event: Event) {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement)) return;
      seekingRef.current = false;
      lastTimeRef.current = video.currentTime;
    }

    document.addEventListener('timeupdate', onTimeUpdate, true);
    document.addEventListener('seeking', onSeeking, true);
    document.addEventListener('seeked', onSeeked, true);
    const settle = window.setInterval(() => seekCollector.flushSettled(), 250);
    const periodic = window.setInterval(flush, SEEK_FLUSH_INTERVAL_MS);
    window.addEventListener('pagehide', flush);

    return () => {
      document.removeEventListener('timeupdate', onTimeUpdate, true);
      document.removeEventListener('seeking', onSeeking, true);
      document.removeEventListener('seeked', onSeeked, true);
      clearInterval(settle);
      clearInterval(periodic);
      window.removeEventListener('pagehide', flush);
    };
  }, [playerRef, tauId, vid]);
}
