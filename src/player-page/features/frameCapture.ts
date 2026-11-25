/**
 * Scene frame capture (UX-ROADMAP steps 2 and 5).
 *
 * Path A draws the <video> (never the WebGPU enhancement canvas on desktop)
 * into a throwaway canvas. Every mirror answers with
 * `Access-Control-Allow-Origin: https://tau-video.xyz` and the desktop app
 * forces `*`, so with crossOrigin="anonymous" the canvas stays clean; a
 * SecurityError is still caught explicitly and reported as `tainted` so the
 * caller can fall back to path B: the nearest preview-thumbnail cue Vidstack
 * has already loaded (no extra tau request).
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

export const MAX_CAPTURE_WIDTH = 1280;
export const CAPTURE_QUALITY = 0.82;

export type FrameCaptureResult =
  | { kind: 'frame'; blob: Blob; width: number; height: number; type: string }
  | { kind: 'tainted' }
  | { kind: 'unavailable' };

/** Scales down to MAX_CAPTURE_WIDTH, keeps the aspect ratio, never upscales. */
export function captureSize(
  videoWidth: number,
  videoHeight: number,
  maxWidth = MAX_CAPTURE_WIDTH
): { width: number; height: number } | null {
  if (!(videoWidth > 0) || !(videoHeight > 0)) return null;
  const scale = Math.min(1, maxWidth / videoWidth);
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch (err) {
      // Tainted canvases throw synchronously here in some engines.
      if (err instanceof DOMException && err.name === 'SecurityError') throw err;
      resolve(null);
    }
  });
}

export function isSecurityError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'SecurityError') ||
    (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'SecurityError')
  );
}

export async function captureVideoFrame(video: HTMLVideoElement | null): Promise<FrameCaptureResult> {
  if (!video || video.readyState < 2) return { kind: 'unavailable' };
  const size = captureSize(video.videoWidth, video.videoHeight);
  if (!size) return { kind: 'unavailable' };

  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { kind: 'unavailable' };

  try {
    ctx.drawImage(video, 0, 0, size.width, size.height);
    // Safari cannot encode WebP and silently hands back PNG, which at 1280 px
    // can pass the 2 MB upload limit — fall back to JPEG there.
    let blob = await toBlob(canvas, 'image/webp', CAPTURE_QUALITY);
    if (!blob || blob.type !== 'image/webp') {
      blob = await toBlob(canvas, 'image/jpeg', CAPTURE_QUALITY);
    }
    if (!blob) return { kind: 'unavailable' };
    return { kind: 'frame', blob, width: size.width, height: size.height, type: blob.type };
  } catch (err) {
    if (isSecurityError(err)) return { kind: 'tainted' };
    return { kind: 'unavailable' };
  }
}

export interface ThumbnailLike {
  startTime: number;
  endTime?: number;
  url: URL | string;
}

/** The preview thumbnail covering `time` (the latest one starting at or before it). */
export function nearestThumbnail<T extends ThumbnailLike>(thumbnails: readonly T[], time: number): T | null {
  let best: T | null = null;
  for (const thumb of thumbnails) {
    if (thumb.startTime <= time && (!best || thumb.startTime > best.startTime)) best = thumb;
  }
  return best ?? (thumbnails.length > 0 ? thumbnails[0] : null);
}
