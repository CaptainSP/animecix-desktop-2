/**
 * Clip range rules for the desktop clip mode (UX-ROADMAP step 14).
 * Desktop-only: tau-website has no clip UI by decision.
 */

export const MIN_CLIP_SECONDS = 3;
export const MAX_CLIP_SECONDS = 60;
/** Clip mode opens on the last N seconds before the playhead. */
export const DEFAULT_CLIP_SECONDS = 20;

export interface ClipRange {
  start: number;
  end: number;
}

export function clipLength(range: ClipRange): number {
  return range.end - range.start;
}

export function isValidClip(range: ClipRange, duration?: number): boolean {
  const { start, end } = range;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  if (start < 0) return false;
  const length = end - start;
  if (length < MIN_CLIP_SECONDS || length > MAX_CLIP_SECONDS) return false;
  if (duration && duration > 0 && end > Math.ceil(duration)) return false;
  return true;
}

/** Whole seconds inside [0, duration]. */
export function clampSecond(value: number, duration?: number): number {
  const max = duration && duration > 0 ? Math.floor(duration) : Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(0, Math.round(value)), max);
}

/** Initial range when the viewer presses the scissors at `time`. */
export function initialRange(time: number, duration?: number): ClipRange {
  const end = clampSecond(time, duration);
  const start = clampSecond(end - DEFAULT_CLIP_SECONDS, duration);
  if (end - start >= MIN_CLIP_SECONDS) return { start, end };
  // Too close to the start: open forwards instead.
  return { start, end: clampSecond(start + DEFAULT_CLIP_SECONDS, duration) };
}

/** Range from `openClip`, or null when it is unusable. */
export function rangeFromParent(start: unknown, end: unknown, duration?: number): ClipRange | null {
  const range = { start: clampSecond(Number(start), duration), end: clampSecond(Number(end), duration) };
  return isValidClip(range, duration) ? range : null;
}

export interface ClipSourceEntry {
  label: string;
  url: string;
}

/** At most this many MP4 entries ride along (the main process picks ≤720p). */
const MAX_CLIP_SOURCES = 20;

/**
 * `sources`: the MP4 quality list the player is playing from, so the desktop
 * main process can render the clip itself (CLIP_RENDER_MODE=desktop). It
 * re-validates every URL (https + tau CDN/mirror/R2 host) before ffmpeg sees it.
 */
export function clipRequestMessage(
  range: ClipRange,
  captionId: number | null,
  sources: ClipSourceEntry[] = []
): { start: number; end: number; captionId: number | null; sources: ClipSourceEntry[] } {
  const list = sources
    .filter((s) => s && typeof s.url === 'string' && s.url.startsWith('https://') && typeof s.label === 'string')
    .slice(0, MAX_CLIP_SOURCES)
    .map((s) => ({ label: s.label, url: s.url }));
  return { start: range.start, end: range.end, captionId, sources: list };
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}
