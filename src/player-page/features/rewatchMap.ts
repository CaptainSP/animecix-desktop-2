/**
 * Rewatch map (UX-ROADMAP step 13): a faint wave above the seek bar showing
 * which moments viewers rewind to. The site sends the aggregated buckets once
 * per episode (`{action:'rewatchMap'}`); everything here is pure so it can be
 * tested in animecix-v2/tests/player-page.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

/** 6 h of 5 s buckets — anything longer is not an episode. */
export const MAX_REWATCH_VALUES = 4320;
export const DEFAULT_BUCKET_SECONDS = 5;

export interface RewatchPeak {
  /** Seconds into the episode. */
  t: number;
  /** 0..1, same scale as `values`. */
  value: number;
}

export interface RewatchMap {
  bucketSeconds: number;
  /** Episode length the buckets were built against; null when unknown. */
  duration: number | null;
  /** 0..1 per bucket, bucket i = [i·bucketSeconds, (i+1)·bucketSeconds). */
  values: number[];
  peak: RewatchPeak | null;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Validates a raw parent message. Returns null for anything that should clear
 * the map: not an object, no usable values, or every value zero.
 */
export function sanitizeRewatchMap(raw: unknown): RewatchMap | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  if (!Array.isArray(data.values) || data.values.length === 0) return null;

  const values = data.values
    .slice(0, MAX_REWATCH_VALUES)
    .map((value) => (typeof value === 'number' && Number.isFinite(value) ? clamp01(value) : 0));
  if (!values.some((value) => value > 0)) return null;

  const bucket = Number(data.bucketSeconds);
  const bucketSeconds = Number.isFinite(bucket) && bucket > 0 ? bucket : DEFAULT_BUCKET_SECONDS;

  const rawDuration = Number(data.duration);
  const duration =
    data.duration != null && Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;

  let peak: RewatchPeak | null = null;
  const rawPeak = data.peak as Record<string, unknown> | null | undefined;
  if (rawPeak && typeof rawPeak === 'object') {
    const t = Number(rawPeak.t);
    const value = Number(rawPeak.value);
    const span = duration ?? values.length * bucketSeconds;
    if (Number.isFinite(t) && t >= 0 && t <= span && Number.isFinite(value)) {
      peak = { t, value: clamp01(value) };
    }
  }

  return { bucketSeconds, duration, values, peak };
}

/** Timeline length the wave spans: the player's duration when known. */
export function rewatchSpan(map: RewatchMap, playerDuration: number): number {
  if (Number.isFinite(playerDuration) && playerDuration > 0) return playerDuration;
  return map.duration ?? map.values.length * map.bucketSeconds;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Closed SVG area path for the wave in a `width`×`height` box (y grows down).
 * Each bucket is a point at its centre; quadratic curves through the
 * midpoints keep it smooth without overshooting 0..1.
 */
export function buildRewatchPath(
  values: readonly number[],
  bucketSeconds: number,
  span: number,
  width: number,
  height: number
): string {
  if (values.length === 0 || !(span > 0) || !(width > 0) || !(height > 0)) return '';
  const points: [number, number][] = [];
  for (let i = 0; i < values.length; i++) {
    const t = (i + 0.5) * bucketSeconds;
    if (t > span) break;
    points.push([round((t / span) * width), round(height - clamp01(values[i]) * height)]);
  }
  if (points.length === 0) return '';

  const first = points[0];
  const last = points[points.length - 1];
  let path = `M0 ${height} L0 ${first[1]} L${first[0]} ${first[1]}`;
  for (let i = 1; i < points.length; i++) {
    const [px, py] = points[i - 1];
    const [x, y] = points[i];
    path += ` Q${px} ${py} ${round((px + x) / 2)} ${round((py + y) / 2)}`;
  }
  path += ` L${last[0]} ${last[1]} L${round(width)} ${last[1]} L${round(width)} ${height} Z`;
  return path;
}

/** 754 → "12:34", 3754 → "1:02:34". */
export function formatRewatchTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

export function peakLabel(t: number): string {
  return `En çok tekrar izlenen an · ${formatRewatchTime(t)}`;
}
