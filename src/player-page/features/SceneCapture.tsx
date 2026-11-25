import { useCallback, useEffect, useRef, useState } from 'react';
import { useMediaPlayer, useMediaState, useThumbnails } from '@vidstack/react';
import { CameraIcon } from '@vidstack/react/icons';
import { postToParent } from '../hooks/useParentMessages';
import { captureVideoFrame, nearestThumbnail } from './frameCapture';

/** How long the "Sahne yakalandı" toast stays when nothing else happens. */
const TOAST_VISIBLE_MS = 5000;

export interface SceneEpisode {
  tauId: string;
  videoId: string | undefined;
}

type CapturePayload = Record<string, unknown>;

interface SceneCaptureProps {
  /** Set by this component; called by the control-bar button and `captureFrame`. */
  captureRef: React.MutableRefObject<(() => void) | null>;
  enabled: boolean;
  episode: SceneEpisode;
  /** Preview thumbnails VTT — fallback frame source, already loaded by the layout. */
  thumbnailsSrc: string | undefined;
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

/**
 * "Sahneyi yorumla" (UX-ROADMAP step 5, player side). Pauses, grabs the frame
 * and tells the parent with `{action:'sceneCaptured'}`. In fullscreen the
 * message waits until the viewer leaves fullscreen or presses "Yorum yaz",
 * because the comment form lives on the site and fullscreen would hide it —
 * we never force fullscreen off on our own.
 */
export function SceneCapture({ captureRef, enabled, episode, thumbnailsSrc }: SceneCaptureProps) {
  const player = useMediaPlayer();
  const fullscreen = useMediaState('fullscreen');
  const thumbnails = useThumbnails(thumbnailsSrc ?? null, 'anonymous');
  const [toast, setToast] = useState<{ time: number; fallback: boolean } | null>(null);
  const pendingRef = useRef<CapturePayload | null>(null);
  const busyRef = useRef(false);

  const deliver = useCallback(() => {
    const payload = pendingRef.current;
    if (!payload) return;
    pendingRef.current = null;
    postToParent('sceneCaptured', payload);
  }, []);

  const capture = useCallback(async () => {
    if (!enabled || !player || busyRef.current) return;
    busyRef.current = true;
    try {
      player.pause();
      const time = player.currentTime;
      const video = (player.el?.querySelector('video') ?? null) as HTMLVideoElement | null;
      const base: CapturePayload = {
        time: Math.floor(time),
        duration: player.duration,
        tauId: episode.tauId,
        videoId: episode.videoId ?? null,
      };

      const frame = await captureVideoFrame(video);
      let payload: CapturePayload;
      if (frame.kind === 'frame') {
        payload = {
          ...base,
          source: 'capture',
          blob: frame.blob,
          mimeType: frame.type,
          width: frame.width,
          height: frame.height,
        };
      } else {
        const thumb = nearestThumbnail(thumbnails, time);
        if (thumb) {
          const url = new URL(String(thumb.url));
          payload = {
            ...base,
            source: 'seek_frame',
            seekUrl: url.href,
            seekPath: url.pathname,
            seekSeconds: Math.floor(thumb.startTime),
            seekCoords: thumb.coords ?? null,
            seekSize:
              thumb.width && thumb.height ? { width: thumb.width, height: thumb.height } : null,
            // POST /secure/comments/scene-frame form B wants the sprite crop as [x, y, w, h].
            xywh:
              thumb.coords && thumb.width && thumb.height
                ? [thumb.coords.x, thumb.coords.y, thumb.width, thumb.height]
                : null,
            captureError: frame.kind,
          };
        } else {
          payload = { ...base, source: 'none', captureError: frame.kind };
        }
      }

      pendingRef.current = payload;
      setToast({ time, fallback: payload.source !== 'capture' });
      if (!player.state.fullscreen) deliver();
    } finally {
      busyRef.current = false;
    }
  }, [enabled, player, episode, thumbnails, deliver]);

  useEffect(() => {
    captureRef.current = enabled ? () => void capture() : null;
    return () => {
      captureRef.current = null;
    };
  }, [captureRef, capture, enabled]);

  // Leaving fullscreen is the cue to open the form on the site.
  useEffect(() => {
    if (!fullscreen) deliver();
  }, [fullscreen, deliver]);

  // A different episode drops whatever was waiting.
  useEffect(() => {
    pendingRef.current = null;
    setToast(null);
  }, [episode.tauId]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), TOAST_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  if (!toast) return null;

  return (
    <div className="scene-toast" role="status">
      <CameraIcon className="scene-toast-icon" />
      <div className="scene-toast-text">
        <strong>Sahne yakalandı · {formatTime(toast.time)}</strong>
        {toast.fallback && <span>Tam kare alınamadı — en yakın sahne kullanılacak</span>}
      </div>
      {fullscreen && (
        <button
          type="button"
          className="scene-toast-action"
          onClick={() => {
            player?.exitFullscreen().catch(() => {});
            deliver();
            setToast(null);
          }}
        >
          Yorum yaz
        </button>
      )}
    </div>
  );
}

interface SceneCaptureButtonProps {
  captureRef: React.MutableRefObject<(() => void) | null>;
}

/** Control-bar camera button; lives in a layout slot, so it only gets the ref. */
export function SceneCaptureButton({ captureRef }: SceneCaptureButtonProps) {
  return (
    <button
      type="button"
      className="vds-button scene-capture-button"
      aria-label="Sahneyi yorumla"
      title="Sahneyi yorumla"
      onClick={() => captureRef.current?.()}
    >
      <CameraIcon className="vds-icon" />
    </button>
  );
}
