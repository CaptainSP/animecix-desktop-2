/**
 * Scene markers (UX-ROADMAP step 12, phase 2): small ticks inside the seek bar
 * at moments viewers comment on. The site sends `{action:'sceneMarkers',
 * markers:{t,count}[]}` once per episode (empty list = clear, also in group
 * watch). Pure helpers, tested in animecix-v2/tests/player-page.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

/** Same cap as the site: 5 s buckets of a long episode. */
export const MAX_SCENE_MARKERS = 300;

export interface SceneMarker {
  /** Seconds into the episode. */
  t: number;
  /** Comments in the bucket (≥ 1). */
  count: number;
}

/** Validates the raw `markers` field. Anything unusable is dropped; never throws. */
export function sanitizeSceneMarkers(raw: unknown): SceneMarker[] {
  if (!Array.isArray(raw)) return [];
  const out: SceneMarker[] = [];
  for (const item of raw.slice(0, MAX_SCENE_MARKERS)) {
    if (!item || typeof item !== 'object') continue;
    const t = Number((item as Record<string, unknown>).t);
    const count = Math.floor(Number((item as Record<string, unknown>).count));
    if (!Number.isFinite(t) || t < 0 || !Number.isFinite(count) || count < 1) continue;
    out.push({ t, count });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface PlacedMarker extends SceneMarker {
  /** px from the slider's left edge. */
  x: number;
  /** 0..1 relative to the busiest marker. */
  weight: number;
}

/**
 * Places markers on a `width` px slider spanning `duration` s. Markers past
 * the end are dropped; markers closer than `minGap` px merge into the busier
 * one (counts add up) so a dense episode does not become a solid bar.
 */
export function placeSceneMarkers(
  markers: readonly SceneMarker[],
  duration: number,
  width: number,
  minGap = 6
): PlacedMarker[] {
  if (!(duration > 0) || !(width > 0)) return [];
  const merged: SceneMarker[] = [];
  let lastX = -Infinity;
  for (const marker of markers) {
    if (marker.t > duration) break;
    const x = (marker.t / duration) * width;
    const prev = merged[merged.length - 1];
    if (prev && x - lastX < minGap) {
      const count = prev.count + marker.count;
      merged[merged.length - 1] = { t: marker.count > prev.count ? marker.t : prev.t, count };
      lastX = (merged[merged.length - 1].t / duration) * width;
      continue;
    }
    merged.push({ ...marker });
    lastX = x;
  }
  const max = Math.max(1, ...merged.map((m) => m.count));
  return merged.map((m) => ({
    ...m,
    x: Math.round((m.t / duration) * width * 100) / 100,
    weight: m.count / max,
  }));
}

export function sceneMarkerLabel(count: number): string {
  return `${count} yorum`;
}
